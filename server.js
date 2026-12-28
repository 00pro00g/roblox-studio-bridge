
import express from "express";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
app.use(express.json({ limit: "32kb" }));

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const STUDIO_TOKEN = process.env.STUDIO_TOKEN;
const AI_TOKEN = process.env.AI_TOKEN;
const APP_ACCESS_TOKEN = process.env.APP_ACCESS_TOKEN;

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-6.3-astra";

const commands = [];
const results = [];
let lastStudioPollAt = 0;

function authenticate(token) {
  return (req, res, next) => {
    if (!token) {
      return res.status(503).json({
        error: "Server authentication is not configured."
      });
    }

    if (req.headers.authorization !== `Bearer ${token}`) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    next();
  };
}

const clip = (v, n) =>
  typeof v === "string" ? v.slice(0, n) : "";

// Existing Roblox bridge endpoints
app.get("/health", (_req, res) => {
  res.json({
    online: true,
    service: "Roblox Studio Bridge + StudioAI",
    studioRecentlySeen: Date.now() - lastStudioPollAt < 20000,
    aiConfigured: Boolean(OPENAI_API_KEY),
    appAuthConfigured: Boolean(APP_ACCESS_TOKEN)
  });
});

app.post("/ai/command", authenticate(AI_TOKEN), (req, res) => {
  const command = req.body?.command;

  if (typeof command !== "string" || command.length > 500) {
    return res.status(400).json({ error: "Invalid command" });
  }

  if (commands.length >= 100) {
    return res.status(429).json({ error: "Command queue full" });
  }

  const item = {
    id: crypto.randomUUID(),
    command,
    createdAt: Date.now()
  };

  commands.push(item);
  res.json({ accepted: true, id: item.id });
});

app.get("/studio/next", authenticate(STUDIO_TOKEN), (_req, res) => {
  lastStudioPollAt = Date.now();
  res.json({ command: commands.shift() || null });
});

app.post("/studio/result", authenticate(STUDIO_TOKEN), (req, res) => {
  const { id, status, message } = req.body || {};

  if (typeof id !== "string" || typeof status !== "string") {
    return res.status(400).json({ error: "Invalid result" });
  }

  results.push({
    id,
    status: status.slice(0, 40),
    message: clip(String(message || ""), 1000),
    createdAt: Date.now()
  });

  if (results.length > 100) results.shift();

  res.json({ saved: true });
});

app.get("/ai/results", authenticate(AI_TOKEN), (_req, res) => {
  res.json({ results });
});

// StudioAI connection status
app.get("/app/status", authenticate(APP_ACCESS_TOKEN), (_req, res) => {
  res.json({
    app: "StudioAI",
    provider: "OpenAI",
    aiConfigured: Boolean(OPENAI_API_KEY),
    model: OPENAI_MODEL,
    studioRecentlySeen: Date.now() - lastStudioPollAt < 20000,
    queuedCommands: commands.length
  });
});

// StudioAI OpenAI chat
app.post("/app/chat", authenticate(APP_ACCESS_TOKEN), async (req, res) => {
  if (!OPENAI_API_KEY) {
    return res.status(503).json({
      error: "OpenAI API key is not configured yet.",
      code: "AI_PROVIDER_NOT_CONFIGURED"
    });
  }

  const incoming = Array.isArray(req.body?.messages)
    ? req.body.messages
    : [];

  if (!incoming.length || incoming.length > 16) {
    return res.status(400).json({
      error: "Send between 1 and 16 recent messages."
    });
  }

  const input = incoming
    .filter(m =>
      (m?.role === "user" || m?.role === "assistant") &&
      typeof m?.content === "string"
    )
    .map(m => ({
      role: m.role,
      content: clip(m.content, 5000).trim()
    }))
    .filter(m => m.content);

  if (!input.length || input.at(-1).role !== "user") {
    return res.status(400).json({
      error: "The latest message must be from the user."
    });
  }

  const instructions =
    "You are StudioAI, a capable Roblox Studio development assistant. " +
    "Help with Roblox game design, Luau scripting, debugging, architecture, " +
    "UI and level design. Explain clearly for beginners. " +
    "Never claim you changed Roblox Studio unless confirmed by the plugin. " +
    "Do not suggest arbitrary remote execution. " +
    "The only supported remote action currently is exactly create part. " +
    "For unsupported actions, explain the limitation and provide a plan or code. " +
    "Never reveal secrets.";

  try {
    const upstream = await fetch(
      "https://api.openai.com/v1/responses",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${OPENAI_API_KEY}`
        },
        body: JSON.stringify({
          model: OPENAI_MODEL,
          instructions,
          input,
          max_output_tokens: 2500
        }),
        signal: AbortSignal.timeout(45000)
      }
    );

    const data = await upstream.json().catch(() => ({}));

    if (!upstream.ok) {
      console.error("OpenAI error:", data?.error?.message || upstream.status);

      return res.status(502).json({
        error: clip(data?.error?.message, 400) ||
          "OpenAI request failed.",
        code: "AI_PROVIDER_ERROR"
      });
    }

    const reply = (data.output || [])
      .filter(item => item.type === "message")
      .flatMap(item => item.content || [])
      .filter(part => part.type === "output_text")
      .map(part => part.text || "")
      .join("")
      .trim();

    if (!reply) {
      return res.status(502).json({
        error: "OpenAI returned an empty response."
      });
    }

    res.json({
      reply,
      model: OPENAI_MODEL,
      provider: "OpenAI"
    });

  } catch (e) {
    console.error("OpenAI connection error:", e.message);

    res.status(e?.name === "TimeoutError" ? 504 : 502).json({
      error: e?.name === "TimeoutError"
        ? "AI request timed out."
        : "Could not reach OpenAI.",
      code: "AI_CONNECTION_ERROR"
    });
  }
});

// Only the tested command is currently allowed.
// Roblox Studio plugin approval is still required.
app.post("/app/command", authenticate(APP_ACCESS_TOKEN), (req, res) => {
  if (req.body?.command !== "create part") {
    return res.status(400).json({
      error: "Currently supported: create part."
    });
  }

  if (commands.length >= 100) {
    return res.status(429).json({ error: "Command queue full." });
  }

  const item = {
    id: crypto.randomUUID(),
    command: "create part",
    createdAt: Date.now()
  };

  commands.push(item);

  res.json({
    accepted: true,
    id: item.id,
    approvalRequired: true
  });
});

app.use(express.static(path.join(root, "public")));

app.get("*", (req, res, next) => {
  if (["/app/", "/studio/", "/ai/"].some(prefix =>
    req.path.startsWith(prefix)
  )) {
    return next();
  }

  res.sendFile(path.join(root, "public", "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Roblox Studio Bridge + StudioAI running on ${PORT}`);
});
