import { Router } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireAuth } from "../middleware/auth.js";

/** The Guide page's overview video and its still. They are served through the app, behind the login, instead of as public
 * static files; sendFile answers byte-range requests, which iPhone Safari needs to play and seek a video. */
export const guideMediaRouter = Router();
guideMediaRouter.use(requireAuth);

// server/src/routes/ and server/dist/routes/ are both two levels below server/, where assets/ lives.
const ASSETS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../assets");

const send = (file: string, type: string) => (_req: import("express").Request, res: import("express").Response) => {
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.sendFile(path.join(ASSETS, file), { acceptRanges: true }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: { code: "not_found", message: "Not found." } });
  });
};

guideMediaRouter.get("/overview-video", send("guide-overview.mp4", "video/mp4"));
guideMediaRouter.get("/overview-poster", send("guide-overview-poster.jpg", "image/jpeg"));
