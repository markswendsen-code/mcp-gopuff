#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import {
  closeBrowser,
  checkLoginStatus,
  initiateLogin,
  logout,
  searchProducts,
  getProductDetails,
  getCategories,
  addToCart,
  viewCart,
  getDeliveryEstimate,
  getOrderStatus,
  checkout,
} from "./browser.js";

const server = new Server(
  { name: "strider-gopuff", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "gopuff_status",
      description: "Check current GoPuff login status and session info",
      inputSchema: { type: "object", properties: {}, required: [] },
    },
    {
      name: "gopuff_login",
      description: "Log in to GoPuff with email and password",
      inputSchema: {
        type: "object",
        properties: {
          email: { type: "string", description: "GoPuff account email" },
          password: { type: "string", description: "GoPuff account password" },
        },
        required: ["email", "password"],
      },
    },
    {
      name: "gopuff_logout",
      description: "Log out of GoPuff and clear saved session",
      inputSchema: { type: "object", properties: {}, required: [] },
    },
    {
      name: "search_items",
      description: "Search for products on GoPuff by keyword",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query (e.g. 'chips', 'soda', 'ibuprofen')" },
          limit: { type: "number", description: "Maximum number of results to return (default: 20)" },
        },
        required: ["query"],
      },
    },
    {
      name: "get_product_details",
      description: "Get detailed information about a specific GoPuff product by URL",
      inputSchema: {
        type: "object",
        properties: {
          product_url: { type: "string", description: "URL or path of the product page" },
        },
        required: ["product_url"],
      },
    },
    {
      name: "get_categories",
      description: "List all available product categories on GoPuff",
      inputSchema: { type: "object", properties: {}, required: [] },
    },
    {
      name: "add_to_cart",
      description: "Add a product to the GoPuff cart",
      inputSchema: {
        type: "object",
        properties: {
          product_url: { type: "string", description: "URL or path of the product to add" },
          quantity: { type: "number", description: "Number of items to add (default: 1)" },
        },
        required: ["product_url"],
      },
    },
    {
      name: "view_cart",
      description: "View the current GoPuff cart contents and totals",
      inputSchema: { type: "object", properties: {}, required: [] },
    },
    {
      name: "checkout",
      description: "Place an order on GoPuff. Requires explicit confirmation.",
      inputSchema: {
        type: "object",
        properties: {
          confirm_placement: {
            type: "boolean",
            description: "Must be true to actually place the order. Use false to preview only.",
          },
        },
        required: ["confirm_placement"],
      },
    },
    {
      name: "get_order_status",
      description: "Check the status of a GoPuff order (recent orders or specific order by ID)",
      inputSchema: {
        type: "object",
        properties: {
          order_id: { type: "string", description: "Optional order ID to look up. Omit to see recent orders." },
        },
        required: [],
      },
    },
    {
      name: "get_delivery_estimate",
      description: "Get the estimated delivery time for a zip code",
      inputSchema: {
        type: "object",
        properties: {
          zip_code: { type: "string", description: "Optional zip code to check delivery availability and ETA" },
        },
        required: [],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  function ok(data: unknown) {
    return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
  }

  function err(error: unknown, suggestion?: string) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            success: false,
            error: error instanceof Error ? error.message : String(error),
            suggestion: suggestion ?? "Check your login status with gopuff_status",
          }),
        },
      ],
    };
  }

  try {
    switch (name) {
      case "gopuff_status": {
        const status = await checkLoginStatus();
        return ok({ success: true, ...status });
      }

      case "gopuff_login": {
        const { email, password } = args as { email: string; password: string };
        const result = await initiateLogin(email, password);
        return ok(result);
      }

      case "gopuff_logout": {
        const result = await logout();
        return ok({ success: result.success, message: "Logged out successfully" });
      }

      case "search_items": {
        const { query, limit } = args as { query: string; limit?: number };
        const products = await searchProducts(query, limit ?? 20);
        return ok({ success: true, query, count: products.length, products });
      }

      case "get_product_details": {
        const { product_url } = args as { product_url: string };
        const details = await getProductDetails(product_url);
        return ok({ success: true, ...details });
      }

      case "get_categories": {
        const categories = await getCategories();
        return ok({ success: true, count: categories.length, categories });
      }

      case "add_to_cart": {
        const { product_url, quantity } = args as { product_url: string; quantity?: number };
        const result = await addToCart(product_url, quantity ?? 1);
        return ok(result);
      }

      case "view_cart": {
        const cart = await viewCart();
        return ok({ success: true, ...cart });
      }

      case "checkout": {
        const { confirm_placement } = args as { confirm_placement: boolean };
        const result = await checkout(confirm_placement);
        return ok(result);
      }

      case "get_order_status": {
        const { order_id } = args as { order_id?: string };
        const orders = await getOrderStatus(order_id);
        return ok({ success: true, count: orders.length, orders });
      }

      case "get_delivery_estimate": {
        const { zip_code } = args as { zip_code?: string };
        const estimate = await getDeliveryEstimate(zip_code);
        return ok({ success: true, ...estimate });
      }

      default:
        return err(`Unknown tool: ${name}`, "Use list_tools to see available tools");
    }
  } catch (e) {
    return err(e);
  }
});

server.onclose = async () => {
  await closeBrowser();
};

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("GoPuff MCP server running on stdio");
}

main().catch((e) => {
  console.error("Fatal error:", e);
  process.exit(1);
});
