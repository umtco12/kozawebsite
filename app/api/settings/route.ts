import { getSiteSettings, saveSiteSettings } from "../../../db";
import { adSenseKeys } from "../../../db/google-model.mjs";
import { settingFields, settingGroups, validateSettings } from "../../../db/settings-model.mjs";
import { authorizeAdmin } from "../write-access";

export const dynamic = "force-dynamic";

// Genel form dönen bütün alanları kaydediyor. AdSense ayrı formdan yönetilir.
const generalFields = settingFields.filter((field) => !adSenseKeys.includes(field.key));

export async function GET(request: Request) {
  const auth = authorizeAdmin(request, ["admin", "publisher", "editor", "reporter", "viewer"]);
  if (auth.response) return auth.response;
  return Response.json({ settings: getSiteSettings(), fields: generalFields, groups: settingGroups });
}

export async function PATCH(request: Request) {
  const auth = authorizeAdmin(request, ["admin", "publisher"]);
  if (auth.response) return auth.response;
  try {
    const payload = await request.json() as Record<string, unknown>;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return Response.json({ error: "Geçersiz ayar isteği." }, { status: 400 });
    }
    if (auth.user!.role !== "admin" && adSenseKeys.some((key) => Object.hasOwn(payload, key))) {
      return Response.json({ error: "AdSense ayarlarını yalnızca yönetici değiştirebilir." }, { status: 403 });
    }
    const { values, errors, valid } = validateSettings(payload);
    if (!valid) return Response.json({ error: "Bazı alanlar düzeltilmelidir.", fields: errors }, { status: 400 });
    if (!Object.keys(values).length) return Response.json({ error: "Değiştirilecek alan gönderilmedi." }, { status: 400 });
    if (values.googleAdSenseEnabled === "1" && !values.googleAdSenseId && !getSiteSettings().googleAdSenseId) {
      return Response.json({ error: "AdSense için önce bir yayıncı kimliği girin." }, { status: 400 });
    }
    const expected: Record<string, string> = {};
    if (payload.expectedAdSense !== undefined) {
      const previous = payload.expectedAdSense as Record<string, unknown>;
      for (const key of adSenseKeys) {
        if (typeof previous?.[key] !== "string") return Response.json({ error: "Kayıtlı AdSense bilgileri eksik." }, { status: 400 });
        expected[key] = previous[key];
      }
    }
    return Response.json({ ok: true, settings: saveSiteSettings(values, auth.user!.fullName, expected) });
  } catch (error) {
    if (error instanceof Error && error.message === "EDIT_CONFLICT") {
      return Response.json({ error: "AdSense ayarları başka bir oturumda değişti. Güncel kaydı görmek için AdSense bölümünü yeniden açın." }, { status: 409 });
    }
    return Response.json({ error: error instanceof Error ? error.message : "Ayarlar kaydedilemedi." }, { status: 400 });
  }
}
