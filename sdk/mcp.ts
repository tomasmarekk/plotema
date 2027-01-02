#!/usr/bin/env node
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio"
import { parseArgs } from "node:util"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { connect, PlotemaError } from "./index.js"
import { createServer, resultPages } from "./tools.js"

const usage = [
  "plotema-mcp --workspace DIR [--bridge EXECUTABLE | --desktop EXECUTABLE] [--write [--create]]",
  "plotema-mcp --server ORIGIN [--write]",
  "Use PLOTEMA_SDK_PASSWORD and (for named accounts) PLOTEMA_SDK_USERNAME with --server.",
  "Optional: --exchange DIR for files, --timeout MS for workspace calls.",
  "Defaults to read-only. Uses MCP over stdio. Do not pass passwords as arguments.",
].join("\n")

async function main() {
  const { values: args } = parseArgs({
    options: {
      workspace: { type: "string" },
      bridge: { type: "string" },
      desktop: { type: "string" },
      server: { type: "string" },
      write: { type: "boolean" },
      create: { type: "boolean" },
      exchange: { type: "string" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
    },
  })
  const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
  if (args.help || args.version) {
    console.log(args.version ? version : usage)
    return
  }
  if (!!args.workspace === !!args.server || (args.server && (args.bridge || args.desktop || args.create)))
    throw new PlotemaError("invalid", usage)
  const exchange = args.exchange ? realpathSync(args.exchange) : undefined
  if (exchange && !statSync(exchange).isDirectory()) throw new PlotemaError("invalid", "Expected an exchange directory")
  const common = {
    write: !!args.write,
    timeoutMs: args.timeout ? Number(args.timeout) : args.desktop ? 310_000 : 60_000,
  }
  const client = await connect(
    args.server
      ? {
          ...common,
          origin: args.server,
          username: process.env.PLOTEMA_SDK_USERNAME,
          password: process.env.PLOTEMA_SDK_PASSWORD ?? "",
        }
      : {
          ...common,
          workspace: args.workspace!,
          create: !!args.create,
          desktop: args.desktop && resolve(args.desktop),
          bridge: args.bridge && resolve(args.bridge),
        },
  )
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 64 * 1024 * 1024 })
  const results = resultPages()
  const handle = serveStdio(() => createServer(client, version, exchange, results), { transport })
  async function close() {
    try {
      await handle.close()
    } finally {
      await client.close()
    }
  }
  const shutdown = () => {
    void close().catch(() => {
      process.exitCode = 1
    })
  }
  const onclose = transport.onclose
  transport.onclose = () => {
    onclose?.()
    void client.close().catch(() => {
      process.exitCode = 1
    })
  }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
}

main().catch((e) => {
  console.error(e instanceof PlotemaError ? e.code + ": " + e.message : usage)
  process.exitCode = 1
})
