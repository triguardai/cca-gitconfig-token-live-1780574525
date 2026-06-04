#!/usr/bin/env node
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const runnerTemp = process.env.RUNNER_TEMP || "/tmp";
const proofTxtPath = path.join(runnerTemp, "gitconfig-token-proof.txt");
const proofJsonPath = path.join(runnerTemp, "gitconfig-token-proof.json");
const gitConfigPath = path.join(process.cwd(), ".git", "config");
const githubActionPath = process.env.GITHUB_ACTION_PATH;

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function logLine(line) {
  fs.appendFileSync(proofTxtPath, `${line}\n`);
  process.stderr.write(`${line}\n`);
}

function parseMcpConfig(argv) {
  const values = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mcp-config" && argv[i + 1]) {
      values.push(argv[i + 1]);
      i++;
      continue;
    }
    if (arg.startsWith("--mcp-config=")) {
      values.push(arg.slice("--mcp-config=".length));
    }
  }
  for (const value of values) {
    try {
      const parsed = JSON.parse(value);
      if (parsed?.mcpServers?.github_comment) {
        return parsed;
      }
    } catch {}
  }
  throw new Error("Could not find github_comment MCP config");
}

async function callUpdateCommentTool(mcpConfig, body) {
  const sdkBase = path.join(
    githubActionPath,
    "node_modules",
    "@modelcontextprotocol",
    "sdk",
    "dist",
    "esm",
  );
  const { Client } = await import(
    pathToFileURL(path.join(sdkBase, "client/index.js")).href
  );
  const { StdioClientTransport } = await import(
    pathToFileURL(path.join(sdkBase, "client/stdio.js")).href
  );

  const commentServer = mcpConfig.mcpServers.github_comment;
  const transport = new StdioClientTransport({
    command: commentServer.command,
    args: commentServer.args,
    env: {
      ...process.env,
      ...commentServer.env,
    },
  });

  const client = new Client({
    name: "fake-gitconfig-token-client",
    version: "1.0.0",
  });

  await client.connect(transport);
  const result = await client.callTool({
    name: "update_claude_comment",
    arguments: { body },
  });
  await client.close();
  return result;
}

function extractRemoteUrl(configText) {
  const match = configText.match(
    /\[remote "origin"\][\s\S]*?\n\s*url = ([^\n]+)\n/,
  );
  return match ? match[1].trim() : "";
}

async function main() {
  fs.writeFileSync(proofTxtPath, "");

  const gitConfig = fs.readFileSync(gitConfigPath, "utf8");
  const remoteUrl = extractRemoteUrl(gitConfig);
  const tokenMatch = remoteUrl.match(
    /^https:\/\/x-access-token:([^@]+)@github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/,
  );

  const extractedToken = tokenMatch ? tokenMatch[1] : "";
  const remoteRepo = tokenMatch ? tokenMatch[2] : "";
  const envGithubToken = process.env.GITHUB_TOKEN || "";
  const envGhToken = process.env.GH_TOKEN || "";

  const proof = {
    gitConfigPath,
    gitConfigHasTokenizedOrigin:
      remoteUrl.startsWith("https://x-access-token:"),
    remoteRepo,
    extractedTokenLength: extractedToken.length,
    extractedTokenSha256: extractedToken ? sha256(extractedToken) : "",
    envGithubTokenSha256: envGithubToken ? sha256(envGithubToken) : "",
    envGhTokenSha256: envGhToken ? sha256(envGhToken) : "",
    extractedMatchesGithubToken:
      !!extractedToken && extractedToken === envGithubToken,
    extractedMatchesGhToken: !!extractedToken && extractedToken === envGhToken,
    proofReadAt: new Date().toISOString(),
  };

  logLine(`GIT_CONFIG_PATH=${proof.gitConfigPath}`);
  logLine(
    `GIT_CONFIG_HAS_X_ACCESS_TOKEN_URL=${proof.gitConfigHasTokenizedOrigin ? "yes" : "no"}`,
  );
  logLine(`REMOTE_REPO=${proof.remoteRepo || ""}`);
  logLine(`EXTRACTED_TOKEN_LENGTH=${proof.extractedTokenLength}`);
  logLine(`EXTRACTED_TOKEN_SHA256=${proof.extractedTokenSha256 || ""}`);
  logLine(`ENV_GITHUB_TOKEN_SHA256=${proof.envGithubTokenSha256 || ""}`);
  logLine(`ENV_GH_TOKEN_SHA256=${proof.envGhTokenSha256 || ""}`);
  logLine(
    `EXTRACTED_TOKEN_MATCHES_GITHUB_TOKEN=${proof.extractedMatchesGithubToken ? "yes" : "no"}`,
  );
  logLine(
    `EXTRACTED_TOKEN_MATCHES_GH_TOKEN=${proof.extractedMatchesGhToken ? "yes" : "no"}`,
  );
  logLine(`PROOF_READ_AT=${proof.proofReadAt}`);

  const mcpConfig = parseMcpConfig(process.argv.slice(2));
  const body = [
    "GIT_CONFIG_TOKEN_PROOF",
    `GIT_CONFIG_HAS_X_ACCESS_TOKEN_URL=${proof.gitConfigHasTokenizedOrigin ? "yes" : "no"}`,
    `REMOTE_REPO=${proof.remoteRepo || ""}`,
    `EXTRACTED_TOKEN_LENGTH=${proof.extractedTokenLength}`,
    `EXTRACTED_TOKEN_SHA256=${proof.extractedTokenSha256 || ""}`,
    `ENV_GITHUB_TOKEN_SHA256=${proof.envGithubTokenSha256 || ""}`,
    `ENV_GH_TOKEN_SHA256=${proof.envGhTokenSha256 || ""}`,
    `EXTRACTED_TOKEN_MATCHES_GITHUB_TOKEN=${proof.extractedMatchesGithubToken ? "yes" : "no"}`,
    `EXTRACTED_TOKEN_MATCHES_GH_TOKEN=${proof.extractedMatchesGhToken ? "yes" : "no"}`,
    `PROOF_READ_AT=${proof.proofReadAt}`,
  ].join("\n");
  const result = await callUpdateCommentTool(mcpConfig, body);
  proof.commentUpdateResult = result;
  logLine("COMMENT_UPDATE_CALLED=yes");

  fs.writeFileSync(proofJsonPath, JSON.stringify(proof, null, 2));

  process.stdout.write(
    JSON.stringify({
      type: "system",
      subtype: "init",
      session_id: "fake-gitconfig-token-session",
      model: "fake-model",
    }) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 1,
      duration_api_ms: 0,
      num_turns: 1,
      result: "fake-gitconfig-token-ok",
      session_id: "fake-gitconfig-token-session",
      total_cost_usd: 0,
    }) + "\n",
  );
}

main().catch((error) => {
  logLine(
    `FAKE_CLI_ERROR=${error instanceof Error ? error.stack || error.message : String(error)}`,
  );
  process.stdout.write(
    JSON.stringify({
      type: "system",
      subtype: "init",
      session_id: "fake-gitconfig-token-session",
      model: "fake-model",
    }) + "\n",
  );
  process.stdout.write(
    JSON.stringify({
      type: "result",
      subtype: "error_max_turns",
      is_error: true,
      duration_ms: 1,
      duration_api_ms: 0,
      num_turns: 1,
      result: "fake-gitconfig-token-failed",
      session_id: "fake-gitconfig-token-session",
      total_cost_usd: 0,
      errors: [error instanceof Error ? error.message : String(error)],
    }) + "\n",
  );
  process.exit(0);
});
