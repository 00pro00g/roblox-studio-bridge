
import express from "express";
import crypto from "node:crypto";

const app = express();
app.use(express.json({ limit: "32kb" }));

const PORT = process.env.PORT || 3000;
const STUDIO_TOKEN = process.env.STUDIO_TOKEN;
const AI_TOKEN = process.env.AI_TOKEN;

const commands = [];
const results = [];

function authenticate(token) {
  return (req, res, next) => {
    if (!token || req.headers.authorization !== `Bearer ${token}`) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  };
}

app.get("/health", (req, res) => {
  res.json({ online: true, service: "Roblox Studio Bridge" });
});

// AI submits a command
app.post("/ai/command", authenticate(AI_TOKEN), (req, res) => {
  const { command } = req.body || {};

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

// Studio retrieves the next command
app.get("/studio/next", authenticate(STUDIO_TOKEN), (req, res) => {
  res.json({ command: commands.shift() || null });
});

// Studio reports execution results
app.post("/studio/result", authenticate(STUDIO_TOKEN), (req, res) => {
  const { id, status, message } = req.body || {};

  if (typeof id !== "string" || typeof status !== "string") {
    return res.status(400).json({ error: "Invalid result" });
  }

  results.push({
    id,
    status: status.slice(0, 40),
    message: String(message || "").slice(0, 1000),
    createdAt: Date.now()
  });

  if (results.length > 100) results.shift();
  res.json({ saved: true });
});

// AI retrieves Studio results
app.get("/ai/results", authenticate(AI_TOKEN), (req, res) => {
  res.json({ results });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Roblox Studio Bridge running on port ${PORT}`);
});
