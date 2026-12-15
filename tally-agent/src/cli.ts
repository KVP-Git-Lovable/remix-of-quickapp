// Command-line host for the agent core (no UI). Usage:
//   node src/cli.ts pair [--code TALLY-XXXXXXXXXXXX]
//   node src/cli.ts run
//   node src/cli.ts status
//   node src/cli.ts probe [--raw]
//   node src/cli.ts unpair
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { TallyAgent } from "./agent.ts";
import { FileBacklogStore } from "./backlog.ts";
import { loadConfig, loadTallyConfig } from "./config.ts";
import { toAgentError } from "./errors.ts";
import { createLogger, type LogSink } from "./logger.ts";
import { fileLogSink } from "./logSinks.ts";
import { FileStateStore } from "./state.ts";
import { runProbe } from "./probe.ts";
import { TallyClient } from "./tally/client.ts";
import { identifyCompany } from "./tally/company.ts";
import { DpapiCipher, EncryptedFileTokenStore } from "./tokenStore.ts";

function build() {
  const config = loadConfig();
  const consoleSink: LogSink = (line, level) => (level === "error" || level === "warn" ? console.error(line) : console.log(line));
  const logger = createLogger({ level: config.logLevel, sinks: [consoleSink, fileLogSink(config.dataDir)] });
  const agent = new TallyAgent({
    config,
    logger,
    tokenStore: new EncryptedFileTokenStore(join(config.dataDir, "credential.dat"), new DpapiCipher()),
    stateStore: new FileStateStore(join(config.dataDir, "state.json")),
    backlog: new FileBacklogStore(join(config.dataDir, "earlier-records.json")),
  });
  return { config, logger, agent };
}

function option(args: string[], name: string): string | null {
  const index = args.indexOf(name);
  return index !== -1 && args[index + 1] ? args[index + 1] : null;
}

async function main(argv: string[]): Promise<number> {
  const [command = "help", ...args] = argv;

  if (command === "help" || command === "--help") {
    console.log("Commands: pair [--code CODE] | run | status | probe [--raw] | unpair");
    return 0;
  }

  if (command === "probe") {
    // Local TallyPrime diagnostics only: no QuickApp settings, credential store or log files are touched.
    const tallyConfig = loadTallyConfig();
    const tally = new TallyClient({
      url: tallyConfig.tallyUrl, timeoutMs: tallyConfig.tallyTimeoutMs, exportTimeoutMs: tallyConfig.tallyExportTimeoutMs,
    });
    return runProbe({ tally, url: tallyConfig.tallyUrl, companyName: tallyConfig.tallyCompanyName, raw: args.includes("--raw") });
  }

  const { config, logger, agent } = build();

  if (command === "pair") {
    let code = option(args, "--code");
    if (!code) {
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      code = await prompt.question("Pairing code from the QuickApp Admin Panel: ");
      prompt.close();
    }
    const { agentId } = await agent.pair(code);
    console.log(`Paired. Agent ${agentId}. The credential is stored encrypted for this Windows user.`);
    return 0;
  }

  if (command === "unpair") {
    await agent.unpair();
    console.log("Local credential and pairing state removed. Revoke the agent in the Admin Panel as well if it should stop working.");
    return 0;
  }

  if (command === "status") {
    await agent.init();
    const company = await identifyCompany(agent.tally, config.tallyCompanyName);
    console.log(JSON.stringify({ ...agent.getStatus(), tally: company.status, company: company.status === "connected" ? { guid: company.guid, name: company.name } : null, tally_error: company.error }, null, 2));
    return 0;
  }

  if (command === "run") {
    if (!(await agent.init())) {
      console.error("This agent is not paired. Run: node src/cli.ts pair");
      return 2;
    }
    const controller = new AbortController();
    const stop = () => { logger.info("Stopping"); controller.abort(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    logger.info("Agent started", { agent_version: config.agentVersion, tally_url: config.tallyUrl });
    await agent.run(controller.signal);
    return agent.getStatus().backend === "revoked" ? 3 : 0;
  }

  console.error(`Unknown command: ${command}`);
  return 1;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (raw) => {
    const error = toAgentError(raw);
    // Messages are credential-free by construction; print the code so support can identify the failure.
    console.error(`Error (${error.code}): ${error.message}`);
    process.exitCode = 1;
  },
);
