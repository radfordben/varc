import { offlineBuild } from "./scripts/offline-build.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vitest/config";
import { parseCrewMember, type CrewMember } from "./src/crew.ts";

function crewRelay(): Plugin {
  const crew = new Map<string, CrewMember>();

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });

  const handle = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith("/api/crew")) {
      next();
      return;
    }
    if (req.method === "GET") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ friends: [...crew.values()] }));
      return;
    }
    if (req.method === "POST") {
      try {
        const member = parseCrewMember(JSON.parse(await readBody(req)));
        crew.set(member.id, member);
        res.statusCode = 204;
        res.end();
      } catch (err) {
        res.statusCode = 400;
        res.end(err instanceof Error ? err.message : "Bad crew ping");
      }
      return;
    }
    res.statusCode = 405;
    res.end();
  };

  return {
    name: "varc-crew-relay",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        void handle(req, res, next);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        void handle(req, res, next);
      });
    },
  };
}

export default defineConfig({
  base: process.env.VARC_PAGES === "1" ? "/varc/" : "/",
  plugins: [crewRelay(), offlineBuild()],
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
