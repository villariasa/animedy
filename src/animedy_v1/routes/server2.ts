import { Hono } from "hono";
import { server2PlayerHandler, server2ResolveHandler } from "../handlers/server2.js";

export const server2Routes = new Hono();

server2Routes.post("/resolve", server2ResolveHandler);
server2Routes.get("/player", server2PlayerHandler);

