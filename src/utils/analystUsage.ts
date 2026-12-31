import { indeksKodePosPtenTerpakai } from './ptenUsage';
import { indeksCabangTerpakai } from './cabangUsage';

type Row = Record<string, any>;
const hidup = (r: Row) => r && r.kategori !== 'TIDAK_ANALISA';
const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();

/** PTEN resmi dipakai setelah Fase 1 disetujui, atau sudah masuk Final. */
export function indeksPtenTerpakaiSampaiFase1(analystRows: readonly Row[], finalRows: readonly Row[]) {
  return indeksKodePosPtenTerpakai([
    ...finalRows,
    ...analystRows.filter((r) => hidup(r) && r.fase1Approved),
  ]);
}

/** Cabang resmi dipakai setelah Fase 2 disetujui, atau sudah masuk Final. */
export function indeksCabangTerpakaiSampaiFase2(analystRows: readonly Row[], finalRows: readonly Row[]) {
  return indeksCabangTerpakai([
    ...finalRows,
    ...analystRows.filter((r) => hidup(r) && r.fase2Approved),
  ]);
}

/** Wilayah resmi dipakai bila ada hasil Fase 2 yang sudah disetujui. */
export function indeksWilayahTerpakaiSampaiFase2(analystRows: readonly Row[], finalRows: readonly Row[]) {
  const set = new Set<string>();
  for (const r of [...finalRows, ...analystRows.filter((x) => hidup(x) && x.fase2Approved)]) {
    const w = norm(r.wilayah);
    if (w) set.add(w);
  }
  return set;
}

export const statusDariIndeks = (value: unknown, index: ReadonlySet<string>) =>
  index.has(norm(value)) ? 'Digunakan' : 'Belum digunakan';
