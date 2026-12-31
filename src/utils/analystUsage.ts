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

/** Wilayah master dicocokkan lewat identitas cabangnya, bukan label wilayah. */
export function indeksWilayahMasterTerpakaiSampaiFase2(
  wilayahRows: readonly Row[], analystRows: readonly Row[], finalRows: readonly Row[]
) {
  const sumber = [...finalRows, ...analystRows.filter((r) => hidup(r) && r.fase2Approved)];
  const cabang = new Set<string>();
  for (const r of sumber) for (const k of cabangKeys(r)) cabang.add(k);
  const out = new Set<string>();
  for (const w of wilayahRows) {
    if ([...cabangKeys(w)].some((k) => cabang.has(k))) out.add(norm(w.wilayah));
  }
  return out;
}

function cabangKeys(r: Row): string[] {
  const clean = (v: unknown) => norm(v).replace(/\s+/g, ' ');
  const valid = (v: string) => Boolean(v && v !== '-' && v !== '0');
  const bc = clean(r.branchCode || r['Branch Code']);
  const kc = clean(r.kodeCabang || r['Kode Cabang']);
  const outlet = clean(r.namaOutlet || r['Nama Outlet'] || r.Cabang);
  const alamat = clean(r.alamat || r.ALAMAT);
  const keys: string[] = [];
  if (valid(bc)) keys.push(`bc:${bc}`);
  if (valid(kc) && !keys.includes(`bc:${kc}`)) keys.push(`bc:${kc}`);
  if (outlet && alamat) keys.push(`oa:${outlet}|${alamat}`);
  return keys;
}

export const statusDariIndeks = (value: unknown, index: ReadonlySet<string>) =>
  index.has(norm(value)) ? 'Digunakan' : 'Belum digunakan';
