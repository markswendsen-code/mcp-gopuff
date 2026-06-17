import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { saveCookies, loadCookies, saveSessionInfo, loadSessionInfo, clearAuthData } from "./auth.js";

const BASE_URL = "https://www.gopuff.com";

let browser: Browser | null = null;
let context: BrowserContext | null = null;
let page: Page | null = null;

async function getBrowser(): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
  if (!browser || !context || !page) {
    browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-blink-features=AutomationControlled",
        "--disable-infobars",
        "--window-size=1280,800",
      ],
    });

    context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 800 },
      locale: "en-US",
    });

    // Mask webdriver flag
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => false });
    });

    // Load saved cookies if available
    await loadCookies(context);

    page = await context.newPage();
  }
  return { browser, context, page };
}

export async function closeBrowser(): Promise<void> {
  if (context) {
    await saveCookies(context);
  }
  if (browser) {
    await browser.close();
    browser = null;
    context = null;
    page = null;
  }
}

export async function checkLoginStatus(): Promise<{
  isLoggedIn: boolean;
  userEmail?: string;
  zipCode?: string;
}> {
  const { page, context } = await getBrowser();

  try {
    await page.goto(`${BASE_URL}/store`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2000);

    // Check for account indicators
    const accountEl = await page.$('[data-testid="account-menu"], [aria-label="Account"], .account-icon');
    const isLoggedIn = accountEl !== null;

    // Try to grab zip code from delivery address display
    let zipCode: string | undefined;
    try {
      const addressEl = await page.$('[data-testid="delivery-address"], .delivery-location, [aria-label*="delivery"]');
      if (addressEl) {
        const text = await addressEl.textContent();
        const zipMatch = text?.match(/\b\d{5}\b/);
        if (zipMatch) zipCode = zipMatch[0];
      }
    } catch {
      // ignore
    }

    const session = loadSessionInfo();
    if (isLoggedIn && session) {
      saveSessionInfo({ ...session, isLoggedIn: true, lastUpdated: new Date().toISOString(), zipCode });
    }

    return { isLoggedIn, userEmail: session?.userEmail, zipCode };
  } catch (err) {
    return { isLoggedIn: false };
  }
}

export async function initiateLogin(email: string, password: string): Promise<{ success: boolean; message: string }> {
  const { page, context } = await getBrowser();

  try {
    await page.goto(`${BASE_URL}/sign-in`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(1500);

    // Fill email
    await page.fill('input[type="email"], input[name="email"], #email', email);
    await page.waitForTimeout(500);

    // Fill password
    await page.fill('input[type="password"], input[name="password"], #password', password);
    await page.waitForTimeout(500);

    // Submit
    await page.click('button[type="submit"], button:has-text("Sign in"), button:has-text("Log in")');
    await page.waitForTimeout(3000);

    // Check if login succeeded
    const currentUrl = page.url();
    const isOnStorePage = currentUrl.includes("/store") || currentUrl.includes("/dashboard") || currentUrl === BASE_URL + "/";

    if (isOnStorePage) {
      await saveCookies(context);
      saveSessionInfo({
        isLoggedIn: true,
        userEmail: email,
        lastUpdated: new Date().toISOString(),
      });
      return { success: true, message: "Successfully logged in" };
    }

    // Check for error message
    const errorEl = await page.$('.error-message, [role="alert"], [data-testid="error"]');
    const errorText = errorEl ? await errorEl.textContent() : "Login failed";
    return { success: false, message: errorText || "Login failed" };
  } catch (err) {
    return { success: false, message: `Login error: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function logout(): Promise<{ success: boolean }> {
  const { page } = await getBrowser();
  try {
    await page.goto(`${BASE_URL}/sign-out`, { waitUntil: "domcontentloaded", timeout: 10000 });
    clearAuthData();
    return { success: true };
  } catch {
    clearAuthData();
    return { success: true };
  }
}

export interface Product {
  id?: string;
  name: string;
  price?: string;
  originalPrice?: string;
  imageUrl?: string;
  category?: string;
  available?: boolean;
  url?: string;
}

export async function searchProducts(query: string, limit = 20): Promise<Product[]> {
  const { page, context } = await getBrowser();

  try {
    const searchUrl = `${BASE_URL}/store/search?q=${encodeURIComponent(query)}`;
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2500);

    // Try to close any modals (location, age verification, etc.)
    try {
      await page.click('[data-testid="modal-close"], button[aria-label="Close"], .modal-close', { timeout: 2000 });
    } catch {
      // no modal
    }

    const products: Product[] = [];

    // Try multiple selector patterns
    const productSelectors = [
      '[data-testid="product-card"]',
      '[data-testid="item-card"]',
      '.product-card',
      '.item-card',
      '[class*="ProductCard"]',
      '[class*="ItemCard"]',
    ];

    let productEls: any[] = [];
    for (const sel of productSelectors) {
      productEls = await page.$$(sel);
      if (productEls.length > 0) break;
    }

    for (const el of productEls.slice(0, limit)) {
      try {
        const name =
          (await el.$eval('[data-testid="product-name"], .product-name, h3, h2', (n: Element) => n.textContent?.trim())) || "";
        const price =
          (await el.$eval('[data-testid="product-price"], .product-price, [class*="price"]', (n: Element) => n.textContent?.trim()).catch(() => "")) || "";
        const imageUrl =
          (await el.$eval("img", (n: HTMLImageElement) => n.src).catch(() => "")) || "";
        const href =
          (await el.$eval("a", (n: HTMLAnchorElement) => n.href).catch(() => "")) || "";

        if (name) {
          products.push({
            name,
            price,
            imageUrl,
            url: href,
            available: true,
          });
        }
      } catch {
        // skip malformed cards
      }
    }

    await saveCookies(context);
    return products;
  } catch (err) {
    throw new Error(`Search failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface ProductDetails extends Product {
  description?: string;
  weight?: string;
  brand?: string;
  nutritionInfo?: string;
  inStock?: boolean;
  quantity?: number;
}

export async function getProductDetails(productUrl: string): Promise<ProductDetails> {
  const { page, context } = await getBrowser();

  const fullUrl = productUrl.startsWith("http") ? productUrl : `${BASE_URL}${productUrl}`;

  try {
    await page.goto(fullUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2000);

    const name = await page
      .$eval('[data-testid="product-title"], h1, [class*="ProductTitle"]', (el: Element) => el.textContent?.trim())
      .catch(() => "");

    const price = await page
      .$eval('[data-testid="product-price"], [class*="Price"], .price', (el: Element) => el.textContent?.trim())
      .catch(() => "");

    const description = await page
      .$eval('[data-testid="product-description"], .product-description, [class*="Description"]', (el: Element) => el.textContent?.trim())
      .catch(() => "");

    const brand = await page
      .$eval('[data-testid="product-brand"], .brand, [class*="Brand"]', (el: Element) => el.textContent?.trim())
      .catch(() => "");

    const weight = await page
      .$eval('[data-testid="product-weight"], .weight, [class*="Weight"]', (el: Element) => el.textContent?.trim())
      .catch(() => "");

    const imageUrl = await page
      .$eval('[data-testid="product-image"] img, .product-image img, [class*="ProductImage"] img', (el: HTMLImageElement) => el.src)
      .catch(() => "");

    const inStockEl = await page.$('[data-testid="out-of-stock"], .out-of-stock, [class*="OutOfStock"]');
    const inStock = inStockEl === null;

    await saveCookies(context);

    return {
      name: name || "",
      price,
      description,
      brand,
      weight,
      imageUrl,
      url: fullUrl,
      inStock,
      available: inStock,
    };
  } catch (err) {
    throw new Error(`Failed to get product details: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface Category {
  name: string;
  url: string;
  subcategories?: string[];
}

export async function getCategories(): Promise<Category[]> {
  const { page, context } = await getBrowser();

  try {
    await page.goto(`${BASE_URL}/store`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2500);

    // Try to close modals
    try {
      await page.click('[data-testid="modal-close"], button[aria-label="Close"]', { timeout: 2000 });
    } catch {
      // no modal
    }

    const categories: Category[] = [];

    const categorySelectors = [
      '[data-testid="category-link"]',
      '[data-testid="department-link"]',
      'nav a[href*="/store/"]',
      '[class*="Category"] a',
      '[class*="Department"] a',
      'aside a[href*="/store/"]',
    ];

    let catEls: any[] = [];
    for (const sel of categorySelectors) {
      catEls = await page.$$(sel);
      if (catEls.length > 0) break;
    }

    const seen = new Set<string>();
    for (const el of catEls.slice(0, 30)) {
      try {
        const name = await el.textContent();
        const href = await el.getAttribute("href");
        if (name?.trim() && href && !seen.has(href)) {
          seen.add(href);
          categories.push({
            name: name.trim(),
            url: href.startsWith("http") ? href : `${BASE_URL}${href}`,
          });
        }
      } catch {
        // skip
      }
    }

    await saveCookies(context);

    // Return fallback categories if scraping fails
    if (categories.length === 0) {
      return [
        { name: "Snacks", url: `${BASE_URL}/store/snacks` },
        { name: "Drinks", url: `${BASE_URL}/store/drinks` },
        { name: "Alcohol", url: `${BASE_URL}/store/alcohol` },
        { name: "Frozen", url: `${BASE_URL}/store/frozen` },
        { name: "Personal Care", url: `${BASE_URL}/store/personal-care` },
        { name: "Household", url: `${BASE_URL}/store/household` },
        { name: "Baby", url: `${BASE_URL}/store/baby` },
        { name: "Pet", url: `${BASE_URL}/store/pet` },
        { name: "Electronics", url: `${BASE_URL}/store/electronics` },
        { name: "Over the Counter", url: `${BASE_URL}/store/otc` },
      ];
    }

    return categories;
  } catch (err) {
    throw new Error(`Failed to get categories: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface CartItem {
  name: string;
  price?: string;
  quantity: number;
  imageUrl?: string;
}

export interface CartContents {
  items: CartItem[];
  subtotal?: string;
  deliveryFee?: string;
  total?: string;
  itemCount: number;
}

export async function addToCart(productUrl: string, quantity = 1): Promise<{ success: boolean; message: string }> {
  const { page, context } = await getBrowser();

  const fullUrl = productUrl.startsWith("http") ? productUrl : `${BASE_URL}${productUrl}`;

  try {
    await page.goto(fullUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2000);

    // Try to increase quantity if > 1
    if (quantity > 1) {
      for (let i = 1; i < quantity; i++) {
        try {
          await page.click('[data-testid="quantity-increment"], [aria-label="increase quantity"], button:has-text("+")');
          await page.waitForTimeout(300);
        } catch {
          break;
        }
      }
    }

    // Click add to cart
    const addButtonSelectors = [
      '[data-testid="add-to-cart-button"]',
      'button:has-text("Add to Cart")',
      'button:has-text("Add to cart")',
      'button:has-text("Add")',
      '[class*="AddToCart"]',
    ];

    let clicked = false;
    for (const sel of addButtonSelectors) {
      try {
        await page.click(sel, { timeout: 3000 });
        clicked = true;
        break;
      } catch {
        // try next
      }
    }

    if (!clicked) {
      return { success: false, message: "Could not find Add to Cart button" };
    }

    await page.waitForTimeout(1500);
    await saveCookies(context);

    return { success: true, message: `Added ${quantity}x item to cart` };
  } catch (err) {
    return { success: false, message: `Failed to add to cart: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function viewCart(): Promise<CartContents> {
  const { page, context } = await getBrowser();

  try {
    await page.goto(`${BASE_URL}/store/cart`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2000);

    const items: CartItem[] = [];

    const itemSelectors = [
      '[data-testid="cart-item"]',
      '[data-testid="line-item"]',
      '.cart-item',
      '[class*="CartItem"]',
      '[class*="LineItem"]',
    ];

    let itemEls: any[] = [];
    for (const sel of itemSelectors) {
      itemEls = await page.$$(sel);
      if (itemEls.length > 0) break;
    }

    for (const el of itemEls) {
      try {
        const name = await el.$eval('[data-testid="item-name"], .item-name, h3, h4, [class*="Name"]', (n: Element) => n.textContent?.trim()).catch(() => "");
        const price = await el.$eval('[data-testid="item-price"], .item-price, [class*="Price"]', (n: Element) => n.textContent?.trim()).catch(() => "");
        const quantityText = await el.$eval('[data-testid="item-quantity"], .item-quantity, [class*="Quantity"]', (n: Element) => n.textContent?.trim()).catch(() => "1");
        const imageUrl = await el.$eval("img", (n: HTMLImageElement) => n.src).catch(() => "");

        if (name) {
          items.push({
            name,
            price,
            quantity: parseInt(quantityText || "1", 10) || 1,
            imageUrl,
          });
        }
      } catch {
        // skip
      }
    }

    const subtotal = await page.$eval('[data-testid="subtotal"], .subtotal, [class*="Subtotal"]', (el: Element) => el.textContent?.trim()).catch(() => "");
    const deliveryFee = await page.$eval('[data-testid="delivery-fee"], .delivery-fee, [class*="DeliveryFee"]', (el: Element) => el.textContent?.trim()).catch(() => "");
    const total = await page.$eval('[data-testid="total"], .order-total, [class*="Total"]:not([class*="Sub"])', (el: Element) => el.textContent?.trim()).catch(() => "");

    await saveCookies(context);

    return {
      items,
      subtotal,
      deliveryFee,
      total,
      itemCount: items.length,
    };
  } catch (err) {
    throw new Error(`Failed to view cart: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface DeliveryEstimate {
  minMinutes?: number;
  maxMinutes?: number;
  displayText?: string;
  available: boolean;
  zipCode?: string;
}

export async function getDeliveryEstimate(zipCode?: string): Promise<DeliveryEstimate> {
  const { page, context } = await getBrowser();

  try {
    await page.goto(`${BASE_URL}/store`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2000);

    // If zipCode provided, try to set it
    if (zipCode) {
      try {
        await page.click('[data-testid="delivery-address"], [aria-label="Change delivery address"], .delivery-location', { timeout: 3000 });
        await page.waitForTimeout(1000);
        await page.fill('input[placeholder*="zip"], input[name="zipCode"], input[type="text"]', zipCode);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(2000);
      } catch {
        // couldn't set zip
      }
    }

    // Look for delivery time estimate
    const etaSelectors = [
      '[data-testid="delivery-eta"]',
      '[data-testid="delivery-time"]',
      '.delivery-eta',
      '[class*="DeliveryETA"]',
      '[class*="DeliveryTime"]',
      'text=/\\d+\\s*[-–]\\s*\\d+\\s*min/i',
    ];

    let displayText = "";
    for (const sel of etaSelectors) {
      try {
        displayText = await page.$eval(sel, (el: Element) => el.textContent?.trim() || "");
        if (displayText) break;
      } catch {
        // try next
      }
    }

    // Parse minutes range from text like "20-30 min"
    let minMinutes: number | undefined;
    let maxMinutes: number | undefined;
    const minuteMatch = displayText.match(/(\d+)\s*[-–]\s*(\d+)\s*min/i);
    if (minuteMatch) {
      minMinutes = parseInt(minuteMatch[1], 10);
      maxMinutes = parseInt(minuteMatch[2], 10);
    }

    const session = loadSessionInfo();

    await saveCookies(context);

    return {
      minMinutes,
      maxMinutes,
      displayText: displayText || "Delivery time unavailable",
      available: displayText !== "",
      zipCode: zipCode || session?.zipCode,
    };
  } catch (err) {
    return {
      available: false,
      displayText: `Failed to get estimate: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export interface OrderStatus {
  orderId?: string;
  status?: string;
  estimatedDelivery?: string;
  items?: CartItem[];
  total?: string;
}

export async function getOrderStatus(orderId?: string): Promise<OrderStatus[]> {
  const { page, context } = await getBrowser();

  try {
    const ordersUrl = orderId ? `${BASE_URL}/orders/${orderId}` : `${BASE_URL}/orders`;
    await page.goto(ordersUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(2000);

    const orders: OrderStatus[] = [];

    const orderSelectors = [
      '[data-testid="order-card"]',
      '[data-testid="order-item"]',
      '.order-card',
      '[class*="OrderCard"]',
      '[class*="OrderItem"]',
    ];

    let orderEls: any[] = [];
    for (const sel of orderSelectors) {
      orderEls = await page.$$(sel);
      if (orderEls.length > 0) break;
    }

    for (const el of orderEls.slice(0, 5)) {
      try {
        const oid = await el.getAttribute("data-order-id").catch(() => "");
        const status = await el.$eval('[data-testid="order-status"], .order-status, [class*="Status"]', (n: Element) => n.textContent?.trim()).catch(() => "");
        const estimatedDelivery = await el.$eval('[data-testid="eta"], .eta, [class*="ETA"]', (n: Element) => n.textContent?.trim()).catch(() => "");
        const total = await el.$eval('[data-testid="order-total"], .order-total, [class*="Total"]', (n: Element) => n.textContent?.trim()).catch(() => "");

        orders.push({ orderId: oid || orderId, status, estimatedDelivery, total, items: [] });
      } catch {
        // skip
      }
    }

    await saveCookies(context);

    if (orders.length === 0 && orderId) {
      // Single order page fallback
      const status = await page.$eval('[data-testid="order-status"], .order-status, h2, h1', (el: Element) => el.textContent?.trim()).catch(() => "");
      orders.push({ orderId, status: status || "Status unavailable", items: [] });
    }

    return orders;
  } catch (err) {
    throw new Error(`Failed to get order status: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function checkout(confirmPlacement: boolean): Promise<{ success: boolean; message: string; orderId?: string }> {
  if (!confirmPlacement) {
    return {
      success: false,
      message: "Order not placed. Set confirmPlacement: true to confirm checkout.",
    };
  }

  const { page, context } = await getBrowser();

  try {
    await page.goto(`${BASE_URL}/store/cart`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(1500);

    // Click checkout button
    const checkoutSelectors = [
      '[data-testid="checkout-button"]',
      'button:has-text("Checkout")',
      'button:has-text("Place Order")',
      'a:has-text("Checkout")',
    ];

    let clicked = false;
    for (const sel of checkoutSelectors) {
      try {
        await page.click(sel, { timeout: 3000 });
        clicked = true;
        break;
      } catch {
        // try next
      }
    }

    if (!clicked) {
      return { success: false, message: "Could not find Checkout button" };
    }

    await page.waitForTimeout(3000);

    // Try to confirm order on confirmation page
    try {
      await page.click('[data-testid="place-order-button"], button:has-text("Place Order"), button:has-text("Confirm Order")', { timeout: 5000 });
      await page.waitForTimeout(3000);
    } catch {
      // may auto-submit
    }

    // Look for order confirmation
    const confirmationSelectors = [
      '[data-testid="order-confirmation"]',
      '[data-testid="order-id"]',
      '.order-confirmation',
      '[class*="OrderConfirmation"]',
    ];

    let orderId: string | undefined;
    for (const sel of confirmationSelectors) {
      try {
        const text = await page.$eval(sel, (el: Element) => el.textContent?.trim());
        const idMatch = text?.match(/#?([A-Z0-9]{6,})/);
        if (idMatch) {
          orderId = idMatch[1];
          break;
        }
      } catch {
        // try next
      }
    }

    await saveCookies(context);

    // VERIFY-OR-FAIL-LOUD: a real order confirmation ID must be read from the
    // page before we claim success. The "place order" click above can be
    // swallowed by its catch, so reaching this point does NOT prove the order
    // was placed. Without a confirmation ID, the order status is UNKNOWN and we
    // must NOT report success or fabricate an ID.
    if (!orderId) {
      return {
        success: false,
        message:
          "Checkout was attempted but NO order confirmation ID could be read from the page. " +
          "Order status is UNKNOWN \u2014 it may or may not have been placed. " +
          "Check your GoPuff order history before retrying to avoid a duplicate order.",
      };
    }

    return {
      success: true,
      message: `Order placed successfully! Order ID: ${orderId}`,
      orderId,
    };
  } catch (err) {
    return { success: false, message: `Checkout failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
