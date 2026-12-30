import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getD1, getCloudflareEnv } from "./d1.server";
import { FALLBACK_LANGUAGES } from "./i18n";

type WorkersAiBinding = {
  run(
    model: string,
    input: { text: string; source_lang: string; target_lang: string },
  ): Promise<{
    translated_text?: string;
    translation?: string;
  }>;
};

async function ensureFallbackLanguages() {
  const db = getD1();
  await db.batch(
    FALLBACK_LANGUAGES.map((language) =>
      db
        .prepare(
          `INSERT INTO languages (code,name,native_name,enabled,is_default,rtl,sort_order)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(code) DO NOTHING`,
        )
        .bind(
          language.code,
          language.name,
          language.nativeName,
          1,
          language.isDefault ? 1 : 0,
          language.rtl ? 1 : 0,
          language.sortOrder,
        ),
    ),
  );
}

/**
 * Vertalingen worden eerst uit D1 gelezen. Ontbrekende teksten worden met
 * Cloudflare Workers AI vertaald en in D1 gecachet. Handmatige adminvertalingen
 * blijven leidend en worden nooit door automatische vertalingen overschreven.
 */
export const translateTexts = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        lang: z.string().min(2).max(5),
        texts: z.array(z.string().min(1).max(400)).max(30),
      })
      .parse(input),
  )
  .handler(async ({ data }): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    const lang = data.lang.split("-")[0].toLowerCase();
    if (lang === "nl" || data.texts.length === 0) return out;

    const texts = Array.from(new Set(data.texts.map((text) => text.trim()).filter(Boolean)));
    if (texts.length === 0) return out;

    const db = getD1();
    await ensureFallbackLanguages();
    const placeholders = texts.map(() => "?").join(",");
    const cached = await db
      .prepare(`SELECT key,value FROM translations WHERE lang_code=? AND key IN (${placeholders})`)
      .bind(lang, ...texts)
      .all<{ key: string; value: string }>();
    for (const row of cached.results ?? []) out[row.key] = row.value;

    const missing = texts.filter((text) => !out[text]);
    const ai = getCloudflareEnv().AI as WorkersAiBinding | undefined;
    if (!ai || missing.length === 0) return out;

    const generated: Array<{ key: string; value: string }> = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < missing.length) {
        const text = missing[cursor++];
        try {
          const result = await ai.run("@cf/meta/m2m100-1.2b", {
            text,
            source_lang: "nl",
            target_lang: lang,
          });
          const translated = (result.translated_text ?? result.translation ?? "").trim();
          if (translated && translated !== text) {
            out[text] = translated;
            generated.push({ key: text, value: translated });
          }
        } catch {
          // Bij een tijdelijke AI-storing blijft alleen deze tekst Nederlands.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, missing.length) }, () => worker()));

    if (generated.length > 0) {
      await db.batch(
        generated.map(({ key, value }) =>
          db
            .prepare(
              `INSERT INTO translations (id,lang_code,key,value)
          VALUES (?,?,?,?) ON CONFLICT(lang_code,key) DO NOTHING`,
            )
            .bind(crypto.randomUUID(), lang, key, value),
        ),
      );
    }
    return out;
  });

export const getLanguageTranslations = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => z.object({ lang: z.string().min(2).max(5) }).parse(input))
  .handler(async ({ data }) => {
    const lang = data.lang.split("-")[0].toLowerCase();
    if (lang === "nl") return {};
    try {
      const rows = await getD1()
        .prepare("SELECT key,value FROM translations WHERE lang_code=? ORDER BY key")
        .bind(lang)
        .all<{ key: string; value: string }>();
      return Object.fromEntries((rows.results ?? []).map((row) => [row.key, row.value]));
    } catch {
      return {};
    }
  });

export const getEnabledLanguages = createServerFn({ method: "GET" }).handler(async () => {
  try {
    await ensureFallbackLanguages();
    const rows = await getD1()
      .prepare(
        "SELECT code,name,native_name,enabled,is_default,rtl,sort_order FROM languages WHERE enabled=1 ORDER BY sort_order,name",
      )
      .all<{
        code: string;
        name: string;
        native_name: string;
        enabled: number;
        is_default: number;
        rtl: number;
        sort_order: number;
      }>();
    if (rows.results?.length) {
      return rows.results.map((row) => ({
        ...row,
        enabled: Number(row.enabled) === 1,
        is_default: Number(row.is_default) === 1,
        rtl: Number(row.rtl) === 1,
      }));
    }
    return FALLBACK_LANGUAGES.map((language) => ({
      code: language.code,
      name: language.name,
      native_name: language.nativeName,
      enabled: true,
      is_default: language.isDefault,
      rtl: language.rtl,
      sort_order: language.sortOrder,
    }));
  } catch {
    return FALLBACK_LANGUAGES.map((language) => ({
      code: language.code,
      name: language.name,
      native_name: language.nativeName,
      enabled: true,
      is_default: language.isDefault,
      rtl: language.rtl,
      sort_order: language.sortOrder,
    }));
  }
});
