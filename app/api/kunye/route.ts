import { createHash } from "node:crypto";
import { getSiteSettings, saveSiteSettings } from "../../../db";
import { imprintError, normalizeImprint, readImprint, type Imprint } from "../../../db/imprint-model";
import { authorizeAdmin } from "../write-access";

export const dynamic = "force-dynamic";

function versionOf(imprint: Imprint) {
  return createHash("sha256").update(JSON.stringify(imprint)).digest("hex");
}

function published(imprint: Imprint) {
  return Response.json({ imprint, version: versionOf(imprint) }, { headers: { "Cache-Control": "no-store" } });
}

export function GET(request: Request) {
  const imprint = readImprint(getSiteSettings(true));
  if (new URL(request.url).searchParams.get("version") === versionOf(imprint)) {
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  return published(imprint);
}

const conflict = () => Response.json({ error: "Künye başka bir oturumda değişti. Değişikliklerinizi kopyalayıp güncel künyeyi yeniden açın." }, { status: 409 });

export async function PATCH(request: Request) {
  const auth = authorizeAdmin(request, ["admin", "publisher"]);
  if (auth.response) return auth.response;
  const body = await request.json().catch(() => null);
  const error = imprintError(body?.imprint);
  if (error) return Response.json({ error: error.message, field: error.field }, { status: 400 });
  const current = getSiteSettings(true);
  if (body.version !== versionOf(readImprint(current))) return conflict();
  const imprint = normalizeImprint(body.imprint);
  const value = JSON.stringify(imprint);
  if (value.length > 100000) return Response.json({ error: "Künye çok uzun. Metinleri kısaltıp yeniden deneyin." }, { status: 400 });
  try {
    saveSiteSettings({ imprint: value }, auth.user!.fullName, { imprint: current.imprint ?? "" });
    return published(imprint);
  } catch (error) {
    if (error instanceof Error && error.message === "EDIT_CONFLICT") return conflict();
    return Response.json({ error: "Künye kaydedilemedi. Lütfen yeniden deneyin." }, { status: 500 });
  }
}
