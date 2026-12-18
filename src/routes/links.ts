import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import {
  createLink,
  deleteLink,
  listLinks,
  updateLink,
} from "../services/links.js";

export const linksRouter = Router();

linksRouter.use(requireAuth);

linksRouter.get("/", async (req, res) => {
  const links = await listLinks(req.user!.userId);
  res.status(200).json({ links });
});

linksRouter.post("/", async (req, res) => {
  const link = await createLink(req.user!.userId, req.body);
  res.status(201).json({ link });
});

linksRouter.patch("/:id", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const link = await updateLink(req.user!.userId, id, req.body);
  res.status(200).json({ link });
});

linksRouter.delete("/:id", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  await deleteLink(req.user!.userId, id);
  res.status(200).json({ ok: true });
});
