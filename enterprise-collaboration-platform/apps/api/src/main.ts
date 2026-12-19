import "reflect-metadata";
import { config as loadEnv } from "dotenv";
loadEnv({ path: process.env.ENV_FILE ?? "../../.env" });
import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
const helmet: (options?: any) => any = require("helmet");
import { json, urlencoded } from "express";
import { AppModule } from "./app.module";

(BigInt.prototype as any).toJSON = function () { return this.toString(); };

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.use(json({ limit: "1mb" }));
  app.use(urlencoded({ extended: true, limit: "1mb" }));
  app.getHttpAdapter().getInstance().set("trust proxy", 1);
  app.use(helmet());
  app.setGlobalPrefix("");
  const allowedOrigins = (process.env.WEB_ORIGIN ?? "http://localhost:3000,http://localhost").split(",").map(x => x.trim());
  app.enableCors({
    origin: (origin, callback) => { if (!origin || allowedOrigins.includes(origin)) callback(null, true); else callback(new Error("Origin not allowed")); },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: false, transform: true }));
  app.enableShutdownHooks();
  await app.listen(Number(process.env.API_PORT ?? 4000), "0.0.0.0");
}
bootstrap();