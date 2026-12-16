import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import helmet from "helmet";
import path from "path";
import dotenv from "dotenv";
import dns from "dns";
import rateLimit from "express-rate-limit";

import { initFirebase } from "./services/notificationService";
import { startScheduler } from "./services/schedulerService";
import { runManualCleanup } from "./services/cleanupScheduler";
import { verifyEmailTransporter } from "./services/emailService";
import { createHash, timingSafeEqual } from "crypto";

import authRoutes from "./routes/auth";
import taskRoutes from "./routes/tasks";
import teamRoutes from "./routes/teams";
import userRoutes from "./routes/users";
import notificationRoutes from "./routes/notifications";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dns.setServers(["8.8.8.8", "8.8.4.4"]);

const app = express();
app.set("trust proxy", 1); // Render is behind a proxy
// 10000 is Render's default and the port the Flutter debug build points at.
const PORT = process.env.PORT || 10000;

// Security & parsing
app.use(helmet());
const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(",").map((o) =>
  o.trim(),
);
app.use(
  cors({
    origin:
      allowedOrigins ??
      ((
        origin: string | undefined,
        cb: (err: Error | null, allow?: boolean) => void,
      ) => cb(null, true)),
    credentials: true,
  }),
);
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Request logging
app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// Public routes
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

app.get("/wake-up", (_req, res) => {
  res.json({
    message: "Server is awake",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

const requireCleanupSecret = (
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) => {
  const expected = process.env.CLEANUP_SECRET;
  if (!expected) {
    res.status(404).json({ message: "Route not found" });
    return;
  }
  const digest = (s: string) => createHash("sha256").update(s).digest();
  const provided = req.header("x-cleanup-secret") ?? "";
  if (!timingSafeEqual(digest(provided), digest(expected))) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  next();
};

const manualCleanupHandler = async (
  _req: express.Request,
  res: express.Response,
) => {
  try {
    const result = await runManualCleanup();
    res.json({ message: "Manual cleanup completed", ...result });
  } catch (err: any) {
    res.status(500).json({ message: "Cleanup failed", error: err.message });
  }
};
app.post("/manual-cleanup", requireCleanupSecret, manualCleanupHandler);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many requests. Please try again later." },
});
app.use("/auth", authLimiter);

// API routes
app.use("/auth", authRoutes);
app.use("/tasks", taskRoutes);
app.use("/teams", teamRoutes);
app.use("/users", userRoutes);
app.use("/notifications", notificationRoutes);
app.get("/", (_req, res) => {
  res.json({
    status: "ok",
    message: "Momentum API is running 🚀",
    health: "/health",
  });
});

// 404 handler
app.use((req, res) => {
  console.log(`404: ${req.method} ${req.originalUrl}`);
  res.status(404).json({
    message: "Route not found",
    method: req.method,
    url: req.originalUrl,
  });
});

// Global error handler
app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error("Unhandled error:", err);
    res.status(500).json({ message: "Internal server error" });
  },
);

// DB + Firebase + Scheduler + start
const startServer = async (): Promise<void> => {
  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI is required");

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
  console.log("MongoDB connected");

  initFirebase();
  startScheduler();

  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`NODE_ENV : ${process.env.NODE_ENV ?? "development"}`);
    console.log(`Health   : http://localhost:${PORT}/health`);
  });

  // Verify email credentials in background — never block server startup
  verifyEmailTransporter().catch(() => {});
};

startServer().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});

export default app;
