import { Hono } from "hono";
import type { AppEnv } from "@udibo/juniper/server";
import { requestLogger } from "@udibo/oauth2/hono/log";

const app = new Hono<AppEnv>();

app.use(requestLogger());

export default app;
