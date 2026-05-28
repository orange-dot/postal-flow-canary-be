import { serve } from "@hono/node-server";
import app from "./app.js";

const port = Number.parseInt(process.env.PORT ?? "8787", 10);

serve(
  {
    fetch: app.fetch,
    port
  },
  (info) => {
    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        service: "postal-flow-canary-api",
        event: "dev_server_started",
        url: `http://127.0.0.1:${info.port}`
      })
    );
  }
);
