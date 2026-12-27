/**
 * Repeatable dataset import: upserts by the dataset's own ids, so running it again
 * updates rows instead of duplicating them. Bad rows are skipped and reported.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { looksLikeInjection, normalizeAllergens, normalizeCity } from "@twiggy/shared";
import { createPrisma } from "../backend/src/db.ts";

const RestaurantRow = z.object({
  id: z.string().min(1), name: z.string().trim().min(1), city: z.string().min(1), cuisine: z.string().trim().min(1),
  description: z.string().nullish(), lat: z.number().min(-90).max(90).nullish(), lng: z.number().min(-180).max(180).nullish(),
  rating: z.number().min(0).max(5).nullish(), open_hours: z.string().nullish(),
  // A missing flag means we can't prove the restaurant is open, so treat it as closed.
  is_open: z.boolean().nullish().transform((v) => v === true), price_band: z.number().int().nullish(),
});
const DishRow = z.object({
  id: z.string().min(1), restaurant_id: z.string().min(1), name: z.string().trim().min(1), description: z.string().nullish(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  // Missing Jain data is never assumed to be Jain-friendly.
  jain_friendly: z.boolean().nullish().transform((v) => v === true),
  spice_level: z.number().int().min(0).max(5).nullish(), allergens: z.array(z.string()).nullish(),
  price: z.number().positive().transform(Math.round), prep_minutes: z.number().int().positive(), rating: z.number().min(0).max(5).nullish(),
  is_available: z.boolean().nullish().transform((v) => v !== false),
});

export function parseHours(text: string | null | undefined): { open: number; close: number } | null {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(text?.trim() ?? "");
  if (!m) return null;
  const [h1, m1, h2, m2] = m.slice(1).map(Number) as [number, number, number, number];
  return h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59 ? null : { open: h1 * 60 + m1, close: h2 * 60 + m2 };
}

export async function importDataset(url = process.env.DATABASE_URL!, log = console.log) {
  const load = (f: string): unknown[] =>
    JSON.parse(readFileSync(fileURLToPath(new URL(`../data/${f}`, import.meta.url)), "utf8"));
  const skipped: string[] = [];
  const parse = <T>(schema: z.ZodType<T>, rows: unknown[], label: string): T[] =>
    rows.flatMap((row, i) => {
      const r = schema.safeParse(row);
      if (r.success) return [r.data];
      skipped.push(`${label} #${i}: ${r.error.issues[0]?.path.join(".")} ${r.error.issues[0]?.message}`);
      return [];
    });
  const restaurants = parse(RestaurantRow, load("restaurants.json"), "restaurant");
  const known = new Set(restaurants.map((r) => r.id));
  const dishes = parse(DishRow, load("dishes.json"), "dish").filter((d) => {
    if (known.has(d.restaurant_id)) return true;
    skipped.push(`dish ${d.id}: unknown restaurant ${d.restaurant_id}`);
    return false;
  });

  const prisma = createPrisma(url);
  try {
    // Set-based upserts keep this fast against remote databases.
    await prisma.$transaction(async (tx) => {
      const r = restaurants.map((x) => ({
        id: x.id, name: x.name, description: x.description ?? "", description_flagged: looksLikeInjection(x.description ?? ""),
        cuisine: x.cuisine, city: normalizeCity(x.city) ?? x.city, latitude: x.lat ?? null, longitude: x.lng ?? null,
        rating: x.rating ?? null, opening_hours: x.open_hours ?? null, is_open: x.is_open, price_band: x.price_band ?? null,
      }));
      await tx.$executeRaw`
        INSERT INTO restaurants (id,name,description,description_flagged,cuisine,city,latitude,longitude,rating,opening_hours,is_open,price_band)
        SELECT id,name,description,description_flagged,cuisine,city,latitude,longitude,rating,opening_hours,is_open,price_band
        FROM jsonb_to_recordset(${JSON.stringify(r)}::jsonb) AS x(id text,name text,description text,description_flagged boolean,cuisine text,city text,latitude float8,longitude float8,rating float8,opening_hours text,is_open boolean,price_band int)
        ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,description_flagged=EXCLUDED.description_flagged,cuisine=EXCLUDED.cuisine,city=EXCLUDED.city,latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,rating=EXCLUDED.rating,opening_hours=EXCLUDED.opening_hours,is_open=EXCLUDED.is_open,price_band=EXCLUDED.price_band`;
      const d = dishes.map((x) => ({
        id: x.id, restaurant_id: x.restaurant_id, name: x.name, description: x.description ?? null, price: x.price, diet_type: x.veg_type,
        is_jain_friendly: x.jain_friendly, spice_level: x.spice_level ?? null, allergens: normalizeAllergens(x.allergens ?? []),
        allergens_known: Array.isArray(x.allergens), preparation_time: x.prep_minutes, rating: x.rating ?? null, is_available: x.is_available,
      }));
      await tx.$executeRaw`
        INSERT INTO dishes (id,restaurant_id,name,description,price,diet_type,is_jain_friendly,spice_level,allergens,allergens_known,preparation_time,rating,is_available)
        SELECT id,restaurant_id,name,description,price,diet_type::"VegType",is_jain_friendly,spice_level,ARRAY(SELECT jsonb_array_elements_text(allergens)),allergens_known,preparation_time,rating,is_available
        FROM jsonb_to_recordset(${JSON.stringify(d)}::jsonb) AS x(id text,restaurant_id text,name text,description text,price int,diet_type text,is_jain_friendly boolean,spice_level int,allergens jsonb,allergens_known boolean,preparation_time int,rating float8,is_available boolean)
        ON CONFLICT (id) DO UPDATE SET restaurant_id=EXCLUDED.restaurant_id,name=EXCLUDED.name,description=EXCLUDED.description,price=EXCLUDED.price,diet_type=EXCLUDED.diet_type,is_jain_friendly=EXCLUDED.is_jain_friendly,spice_level=EXCLUDED.spice_level,allergens=EXCLUDED.allergens,allergens_known=EXCLUDED.allergens_known,preparation_time=EXCLUDED.preparation_time,rating=EXCLUDED.rating,is_available=EXCLUDED.is_available`;
      await tx.openingSchedule.deleteMany();
      await tx.openingSchedule.createMany({
        data: restaurants.flatMap((x) => {
          const h = parseHours(x.open_hours);
          return h ? Array.from({ length: 7 }, (_, dayOfWeek) => ({ restaurantId: x.id, dayOfWeek, openMinute: h.open, closeMinute: h.close })) : [];
        }),
      });
    }, { timeout: 120_000 });
    const result = { restaurants: await prisma.restaurant.count(), dishes: await prisma.dish.count(), flagged: await prisma.restaurant.count({ where: { descriptionFlagged: true } }), skipped };
    log(`Imported ${result.restaurants} restaurants and ${result.dishes} dishes (${result.flagged} descriptions flagged as injections, ${skipped.length} rows skipped).`);
    skipped.slice(0, 20).forEach((s) => log(`  skipped ${s}`));
    return result;
  } finally { await prisma.$disconnect(); }
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("prisma/seed.ts")) await importDataset();
