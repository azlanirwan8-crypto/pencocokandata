import React, { useState, useMemo, useRef, useEffect, useDeferredValue, useCallback } from 'react';
import {
  CheckCircle2,
  RotateCcw,
  Zap,
  Check,
  Search,
  X,
  FileSpreadsheet,
  FileText,
  MapPin,
  Building2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Lock,
  Info,
  Sparkles,
  AlertTriangle,
  ExternalLink,
  Store,
  Undo2,
} from 'lucide-react';
import * as XLSX from 'xlsx-js-style';
import type { AnalystRow, AnalystCoverage } from '../../utils/analystPipeline';
import { cityMatchKey, matchRoleForOutlet, penjelasanFase1, penjelasanFase2, penjelasanFase3, paketFase2DariMaster, barisFinalLengkap } from '../../utils/analystPipeline';
import { useTampilanTersimpan } from '../../utils/useTampilanTersimpan';
import type { KodePosRow } from '../../utils/neonSync';
import type { PTENRecord } from '../PTENData/PTENManager';
import type { MasterRow, TargetRow, WilayahSetting } from '../../types';
import type { RoleMappingRecord } from '../RoleMapping/RoleMappingManager';
import { buildMasterProximityIndex, findClosestMasterRecommendation, type CandidateOption, type RecommendationResult } from '../../utils/recommender';
import { findTopRoleMatchesByLocation, type RoleMatchScored } from '../../utils/roleRecommender';
import { getUnitCategory, getWondrRecommendation } from '../../utils/roleHelpers';
import { extractWilayahFromBranchCode } from '../../utils/normalizer';
import { CandidateDetailModal } from './CandidateDetailModal';
import { AnalystRowDetailModal } from './AnalystRowDetailModal';
import { PtenCityPicker } from './PtenCityPicker';
import { CityOverrideModal } from './CityOverrideModal';
import { ConfirmDialog } from './ConfirmDialog';
import { formatWilayahName, cleanKelurahan, cleanKecamatan, tanggalBerkas, kapital } from '../../utils/normalizer';
import { formatWilayahCode, applyStandardSheetStyle } from '../../utils/excel';
import { barisKeExcelAnalyst, buatDefinisiKolomGrid, JUDUL_KOLOM_ANALYST, type KolomGrid } from '../../utils/finalColumns';
import { exportAnalystExecutivePdf } from '../../utils/pdfExport';
import { useVirtualWindow } from '../../utils/useVirtualWindow';
import { ThFilter } from '../ThFilter';
import { useFilterSort } from '../../utils/useFilterSort';
import type { DefinisiKolomFilter } from '../../utils/filterSort';
import { useNotification } from '../Notification/NotificationContext';
import { indeksWilayahCabang, nyebrangWilayahCabang } from '../../utils/finalAnomaly';

/** Satu sel "validasi fase N" di tab Data Final: badge hasil + alasannya satu baris. */
const SelValidasi: React.FC<{
  p: { label: string; alasan: string; nada: 'ok' | 'waspada' | 'buruk' };
  warnaGaris?: string;
}> = ({ p, warnaGaris }) => {
  const cls = p.nada === 'ok' ? 'badge-match' : p.nada === 'waspada' ? 'badge-level2' : 'badge-diff';
  return (
    <td style={{ textAlign: 'center', borderLeft: warnaGaris }} title={p.alasan}>
      <span className={`badge ${cls}`}>{p.label}</span>
      <div
        style={{
          fontSize: '0.62rem',
          color: '#878a99',
          margin: '2px auto 0',
          maxWidth: '200px',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {p.alasan}
      </div>
    </td>
  );
};

interface AnalystResultsGridProps {
  rows: AnalystRow[];
  onUpdateRow: (updatedRow: AnalystRow) => void;
  onApproveSingleRow: (rowId: string) => void;
  /** "Setujui semua" pada tab manual: baris dianggap bersih, tetap di fase yang sama. */
  onBersihkanManual: (rowIds: string[]) => void;
  /**
   * N3: satu pembaruan array untuk banyak baris terpilih. onUpdateRow per baris akan
   * men-scan ulang seluruh hasil untuk SETIAP baris terpilih, jadi aksi massal wajib
   * lewat jalur ini.
   */
  onPatchMassal: (rowIds: string[], patch: Partial<AnalystRow>) => void;
  onReRunAll: () => void;
  onReRunAnomaliesOnly: () => void;
  isProcessing: boolean;
  wilayahSettings: WilayahSetting[];
  coverage?: AnalystCoverage | null;
  ptenList?: PTENRecord[];
  kodePosRows?: KodePosRow[];
  cityOverrides?: Record<string, string>;
  onApproveCityOverride?: (masterCity: string, ptenKota: string) => void;
  onRemoveCityOverride?: (masterKey: string) => void;
  /** Patokan blok PTEN hasil keputusan operator: kode pos kelurahan → blok PTEN. */
  blokOverrides?: Record<string, string>;
  /** Setujui usulan: blok PTEN yatim dipatok ke kelurahan berkode `kodeKelurahan`. */
  onSetujuiBlok?: (blok: string, kodeKelurahan: string) => void;
  onBatalkanPatokBlok?: (kodeKelurahan: string) => void;
  masterRows?: MasterRow[];
  roleMappingList?: RoleMappingRecord[];
  /** N0 butir 4: baris manual tidak bisa dibetulkan di sini — bawa operator ke menu Data Cabang. */
  onBukaMasterCabang?: () => void;
  /** Sumber yang dipakai run ini — ditulis di header agar hasil bisa dijelaskan ulang. */
  catatanSumber?: string;
}

// Cache rekomendasi Fase 2: mesin ini ±10 ms/baris dan dipanggil ulang tiap jendela
// luncatan bergeser. Ditaruh di luar komponen (map komponen mati saat unmount) dan
// dikunci per indeks master + cabang yang sedang terpasang — lihat `fase2Recs`.
const kunciFase2 = (r: AnalystRow) =>
  `${r.kodePosKelurahan || r.kodePosPten}|${r.kelurahan}|${r.kecamatan}|${r.groupKota || r.kotaPten}|${r.sandiCabang}|${r.namaOutlet}|${r.branchCode}`;
const cacheRecFase2 = new WeakMap<
  ReturnType<typeof buildMasterProximityIndex>,
  Map<string, RecommendationResult | null>
>();

export const AnalystResultsGrid: React.FC<AnalystResultsGridProps> = ({
  rows,
  onUpdateRow,
  onApproveSingleRow,
  onBersihkanManual,
  onPatchMassal,
  onReRunAll,
  onReRunAnomaliesOnly,
  isProcessing,
  wilayahSettings,
  coverage,
  ptenList = [],
  kodePosRows = [],
  cityOverrides = {},
  onApproveCityOverride,
  onRemoveCityOverride,
  blokOverrides = {},
  onSetujuiBlok,
  onBatalkanPatokBlok,
  masterRows = [],
  roleMappingList = [],
  onBukaMasterCabang,
  catatanSumber = '',
}) => {
  const { add: notify } = useNotification();
  // A6: tampilan (tab/filter/cari/urut/halaman) bertahan saat pindah menu — komponen ini
  // di-unmount oleh App saat tab lain aktif. Pilihan kandidat (fase2Choice/fase3RoleChoice)
  // sengaja TIDAK disimpan: kuncinya `id` baris yang berubah tiap kali analisa dijalankan.
  const [activeSubTab, setActiveSubTab] = useTampilanTersimpan<'all' | 'fase1' | 'fase2' | 'fase3'>('tampilan.analyst.subTab', 'fase1');
  const [selectedWilayah, setSelectedWilayah] = useTampilanTersimpan<string>('tampilan.analyst.wilayah', 'ALL');
  const [searchTerm, setSearchTerm] = useTampilanTersimpan<string>('tampilan.analyst.cari', '');
  // Pencarian 83 ribu baris: biarkan input langsung, saring di nilai tertunda
  const deferredSearch = useDeferredValue(searchTerm);
  const [statusFilter, setStatusFilter] = useTampilanTersimpan<
    'ALL' | 'ANOMALI' | 'EXACT_MATCH' | 'HIGH_CONFIDENCE' | 'PENEMPATAN_REVIEW' | 'LINTAS_PROVINSI' | 'F1_FALLBACK' | 'F1_BEDA' | 'F1_TIDAK_ANALISA'
  >('tampilan.analyst.status', 'ALL');
  // Inner tab pada tiap fase: hasil mesin yang siap disetujui vs yang masih butuh
  // kerja operator. Satu state untuk semua fase — hanya labelnya yang berbeda.
  const [innerTab, setInnerTab] = useTampilanTersimpan<'BERES' | 'MANUAL'>('tampilan.analyst.innerTab', 'BERES');
  // Urutan & saringan kepala tabel ditangani `useFilterSort` di bawah (sort + daftar
  // nilai ala Excel); state-nya ikut tersimpan seperti tampilan lain.
  // Pilihan kandidat aktif per baris (rank 1-3) + modal detail kandidat
  const [fase2Choice, setFase2Choice] = useState<Record<string, number>>({});
  const [fase2Detail, setFase2Detail] = useState<{
    row: AnalystRow;
    target: TargetRow;
    rec: RecommendationResult;
    chosen: CandidateOption;
  } | null>(null);
  // Pilihan role mapping per baris Fase 3 (index kandidat 0-2)
  const [fase3RoleChoice, setFase3RoleChoice] = useState<Record<string, number>>({});

  // Konfirmasi "Revisi ke Perlu Analisa Manual" per baris (menggantikan window.confirm).
  const [confirmManualRow, setConfirmManualRow] = useState<AnalystRow | null>(null);
  // Jendela "Detail" per baris (tab Data Final) — baca saja, tidak mengubah data.
  const [detailRow, setDetailRow] = useState<AnalystRow | null>(null);
  // N3: pilihan massal. Disimpan bersama kunci tab-nya di sessionStorage supaya bertahan
  // saat komponen ini di-unmount (pindah menu, pola A6) TETAPI otomatis kosong begitu
  // operator pindah tab fase atau tab Berhasil/Manual — lihat `kunciTab` di blok N3.
  const [pilihan, setPilihan] = useState<{ tab: string; ids: string[] }>(() => {
    try {
      const tersimpan = sessionStorage.getItem('tampilan.analyst.terpilih');
      const nilai = tersimpan ? JSON.parse(tersimpan) : null;
      return nilai && typeof nilai.tab === 'string' && Array.isArray(nilai.ids)
        ? { tab: nilai.tab, ids: nilai.ids.map(String) }
        : { tab: '', ids: [] };
    } catch {
      return { tab: '', ids: [] };
    }
  });
  const [konfirmasiRevisiMassal, setKonfirmasiRevisiMassal] = useState(false);

  // Pagination states
  const [page, setPage] = useTampilanTersimpan<number>('tampilan.analyst.page', 1);
  const [pageSize, setPageSize] = useTampilanTersimpan<number | 'ALL'>('tampilan.analyst.pageSize', 15);

  // Pemetaan kota manual (laporan cakupan): pilihan sementara per kota + modal konfirmasi
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, string>>({});
  const [overrideModal, setOverrideModal] = useState<{
    masterCity: string;
    masterRows: KodePosRow[];
    ptenKota: string;
    ptenKodePos: string[];
  } | null>(null);

  // Daftar nama kota unik di PTEN untuk dropdown pemetaan manual
  const ptenKotaOptions = useMemo(() => {
    const set = new Set<string>();
    ptenList.forEach((p) => {
      const k = String(p.kotaPten || '').trim();
      if (k) set.add(k);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id', { sensitivity: 'base' }));
  }, [ptenList]);

  // Nama kota ASLI dari Data KodePos, dipakai HANYA untuk tampilan kolom pembanding di
  // tab Fase 1 (baris hasil analisa tidak menyimpannya). Kunci: kode pos + kelurahan.
  // Nilainya sudah dikapital di sini supaya sel tabel DAN daftar popover kepala tabel
  // membaca angka yang sama — Data KodePos aslinya campur huruf ("Kabupaten Aceh Selatan").
  const namaKotaKodePos = useMemo(() => {
    const m = new Map<string, string>();
    kodePosRows.forEach((r) => {
      const kel = cleanKelurahan(r.kelurahan || '');
      if (!m.has(`${r.kodePos}|${kel}`)) m.set(`${r.kodePos}|${kel}`, kapital(r.kabupatenKota || ''));
    });
    return m;
  }, [kodePosRows]);
  // useCallback, bukan fungsi baru tiap render: definisi kolom filter menyimpannya,
  // dan identitas yang berubah-ubah akan membuat 83 ribu baris disaring ulang.
  const kotaKodePosDari = useCallback((r: AnalystRow) => {
    const kel = cleanKelurahan(r.kelurahan || '');
    return namaKotaKodePos.get(`${r.kodePosKelurahan}|${kel}`) || namaKotaKodePos.get(`${r.kodePosPten}|${kel}`) || '';
  }, [namaKotaKodePos]);

  const cityRowSummary = useMemo(() => {
    const m = new Map<string, { name: string; kodePos: string; provinsi: string; count: number }>();
    kodePosRows.forEach((r) => {
      const k = cityMatchKey(r.kabupatenKota);
      if (!k) return;
      const s = m.get(k);
      if (s) s.count++;
      else m.set(k, { name: r.kabupatenKota, kodePos: r.kodePos, provinsi: r.provinsi, count: 1 });
    });
    return m;
  }, [kodePosRows]);

  // Baris master milik 1 kota (dipakai modal pratinjau — persis yang akan berpindah)
  const masterRowsForCity = (cityRaw: string): KodePosRow[] => {
    const key = cityMatchKey(cityRaw);
    return kodePosRows.filter((r) => cityMatchKey(r.kabupatenKota) === key);
  };

  // ── FASE 2: 3 rekomendasi outlet terdekat (engine lama recommender.ts, dipakai ulang) ──
  const masterIndex = useMemo(
    () => (masterRows.length > 0 ? buildMasterProximityIndex(masterRows) : null),
    [masterRows]
  );
  // Proyeksi baris hasil analisa → bentuk TargetRow (dipakai recommender & role engine lama)
  const targetFromAnalystRow = (r: AnalystRow): TargetRow => ({
    No: r.no,
    Wilayah: r.wilayah,
    'Sandi Cabang': r.sandiCabang,
    'Branch Code': r.branchCode,
    'Kode Cabang': r.kodeCabang,
    'Nama Outlet': r.namaOutlet,
    'Status Outlet': r.statusOutlet,
    'KODE POS': r.kodePosKelurahan || r.kodePosPten,
    Kelurahan: r.kelurahan,
    Kecamatan: r.kecamatan,
    'Dati II': r.groupKota,
    'Kode Dati II': '',
    Provinsi: r.provinsi,
    // ALAMAT sengaja tidak ikut: nilai itu adalah alamat cabang yang SEDANG terpasang,
    // kalau dikirim mesin akan menganggapnya "satu jalur" dengan dirinya sendiri.
    ALAMAT: '',
    _originalFilledSandiCabang: r.sandiCabang,
    _originalFilledNamaOutlet: r.namaOutlet,
  } as unknown as TargetRow);

  const applyFase2Candidate = (r: AnalystRow, master: MasterRow) => {
    const branchCode = String(master['Branch Code'] || master['Kode Cabang'] || '').trim();
    const resolved = extractWilayahFromBranchCode(branchCode, wilayahSettings, r.wilayah || master.Wilayah || '');
    const finalWilayah = resolved.wilayahName && resolved.wilayahName !== '-' ? resolved.wilayahName : (master.Wilayah || r.wilayah || '');
    const sandiCabang = String(
      master['Sandi Cabang'] ||
        (master.Sandi && master.Cabang ? `${master.Sandi} - ${master.Cabang}` : master.Cabang || master.Sandi || r.sandiCabang)
    );
    const namaOutlet = String(master['Nama Outlet'] || master.Cabang || r.namaOutlet);
    const role = matchRoleForOutlet(master, targetFromAnalystRow(r), roleMappingList, masterRows);
    onUpdateRow({
      ...r,
      wilayah: finalWilayah || r.wilayah,
      sandiCabang,
      branchCode,
      kodeCabang: String(master['Kode Cabang'] || branchCode),
      namaOutlet,
      statusOutlet: String(master['Status Outlet'] || r.statusOutlet || 'Aktif'),
      alamat: String(master.ALAMAT || r.alamat),
      fase2Temuan: [],
      fase2Status: 'OTOMATIS_VALID',
      fase2Sumber: 'PILIHAN_OPERATOR',
      ...role,
      isFinalApproved: role.statusAnalisa === 'EXACT_MATCH' ? r.isFinalApproved : false,
      editedManually: true,
    });
    showToast(`Baris #${r.no}: outlet diganti ke ${namaOutlet} — wilayah & role dihitung ulang`);
  };

  // ── FASE 3: rekomendasi mapping role 3-cabang-terdekat (engine lama, strict 1 pulau) ──
  const masterByBranchCode = useMemo(() => {
    const mp = new Map<string, MasterRow>();
    masterRows.forEach((m) => {
      const bc = String(m['Branch Code'] || m['Kode Cabang'] || '').trim();
      if (bc && !mp.has(bc)) mp.set(bc, m);
    });
    return mp;
  }, [masterRows]);

  const applyFase3Role = (r: AnalystRow, rec: RoleMappingRecord) => {
    const isKc = getUnitCategory(rec.organisasiTujuan) === 'KC';
    const tipeUnit: 'KC' | 'KCP' = isKc ? 'KC' : 'KCP';
    const roleCabsal = rec.qrsCabsal ?? 0;
    const roleCabapv1 = rec.qrsCabapv1 ?? 0;
    const roleCabapv2 = rec.qrsCabapv2 ?? 0;
    const is3RoleLengkap = roleCabsal === 1 && roleCabapv1 === 1 && roleCabapv2 === 1;
    const wondr = getWondrRecommendation(rec);
    onUpdateRow({
      ...r,
      organisasiTujuan: rec.organisasiTujuan,
      tipeUnit,
      roleCabsal,
      roleCabapv1,
      roleCabapv2,
      roleGrandTotal: rec.grandTotal ?? roleCabsal + roleCabapv1 + roleCabapv2,
      is3RoleLengkap,
      alurWondr: wondr?.tier || (is3RoleLengkap ? 'Tier 1: Full Approval KC' : 'Tier 2: Dual Approval KCP via KC'),
      flowDescription: wondr?.desc || r.flowDescription,
      confidenceScore: 100,
      matchingAlgorithm: 'Manual Role Selection (Terdekat, 1 Pulau)',
      // D6: pilihan manual bukan temuan mesin — jangan catat sebagai EXACT_MATCH,
      // kalau tidak akurasi mesin ikut naik oleh keputusan manusia dan barisnya
      // lolos ke Final tanpa pernah diperiksa.
      statusAnalisa: 'HIGH_CONFIDENCE',
      isFinalApproved: false,
      editedManually: true,
    });
    showToast(`Baris #${r.no}: role dipasang ke ${rec.organisasiTujuan}`);
  };

  const openOverrideModal = (masterCity: string) => {
    const k = cityMatchKey(masterCity);
    const ptenKota = overrideDrafts[k] || cityOverrides[k];
    // Klik "Revisi" tanpa kota usulan tidak boleh jadi tombol mati: operator perlu tahu
    // kenapa dialog tidak muncul dan apa yang harus diisi lebih dulu.
    if (!ptenKota) {
      notify(`Kota "${kapital(masterCity)}" belum punya usulan kota PTEN — pilih kota PTEN lebih dulu di baris ini, lalu buka Revisi.`, 'warning');
      return;
    }
    if (!onApproveCityOverride) return;
    const ptenKodePos = Array.from(
      new Set(ptenList.filter((p) => p.kotaPten === ptenKota).map((p) => String(p.kodePosPten || '').trim()).filter(Boolean))
    );
    setOverrideModal({ masterCity, masterRows: masterRowsForCity(masterCity), ptenKota, ptenKodePos });
  };


  // Notifikasi grid dialirkan ke provider global (A1) — tidak ada lagi `setTimeout`
  // tanpa cleanup dan banner yang menempati ruang kerja operator.
  const showToast = (message: string, type: 'success' | 'info' = 'success') => notify(message, type);


  // ── HIGH-PERFORMANCE SINGLE-PASS STAGE PARTITIONING & ANALYTICS O(N) ──
  // Mengelompokkan seluruh dataset dalam 1 pass tunggal untuk menghilangkan loop berulang
  // (sebelumnya ada 5x full scans atas 83.000 data per render).
  // Provinsi/pulau kantor cabang dihitung sekali per perubahan Data Cabang; predikatnya
  // dipakai bersama kartu anomali Data Final dan gerbang setujui massal di App.
  const indeksWilayah = useMemo(() => indeksWilayahCabang(masterRows), [masterRows]);

  const rowAnalytics = useMemo(() => {
    const stageBuckets: Record<1 | 2 | 3 | 4, { beres: AnalystRow[]; manual: AnalystRow[]; all: AnalystRow[] }> = {
      1: { beres: [], manual: [], all: [] },
      2: { beres: [], manual: [], all: [] },
      3: { beres: [], manual: [], all: [] },
      4: { beres: [], manual: [], all: [] },
    };
    const wilayahSet = new Set<string>();

    let total = 0;
    let exact = 0;
    let highConf = 0;
    let anomalies = 0;
    let perluReview = 0;
    let anomali = 0;
    let placementReview = 0;
    let placementVerified = 0;
    let approved = 0;
    let role3Complete = 0;
    let lintasWilayah = 0;
    let f1ApprovedCount = 0;
    let f2ApprovedCount = 0;
    let f3ApprovedCount = 0;
    let f3DilewatiCount = 0;
    let f2TertulisCount = 0;
    let f3TertulisCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const isTidakAnalisa = r.kategori === 'TIDAK_ANALISA';
      if (r.wilayah) wilayahSet.add(r.wilayah);

      // Stage calculation
      let stage: 1 | 2 | 3 | 4 = 4;
      if (isTidakAnalisa || !r.fase1Approved) stage = 1;
      else if (!r.fase2Approved) stage = 2;
      else if (!r.fase3Approved && !r.fase3Dilewati) stage = 3;

      // Is manual needed calculation
      let isManual = !!r.perluManual;
      if (!isManual) {
        if (stage === 1) isManual = isTidakAnalisa;
        else if (stage === 2) isManual = r.fase2Status === 'PERLU_MANUAL';
        else if (stage === 3) isManual = r.statusAnalisa === 'PERLU_REVIEW' || r.statusAnalisa === 'ANOMALI';
      }

      const bucket = stageBuckets[stage];
      bucket.all.push(r);
      if (isManual) {
        bucket.manual.push(r);
      } else {
        bucket.beres.push(r);
      }

      if (!isTidakAnalisa) {
        total++;
        if (r.fase1Approved) f1ApprovedCount++;
        if (r.fase2Approved) f2ApprovedCount++;
        if (r.fase3Approved) f3ApprovedCount++;
        if (r.fase3Dilewati) f3DilewatiCount++;
        if (barisFinalLengkap(r)) f2TertulisCount++;
        if (r.statusAnalisa && r.statusAnalisa !== 'MENUNGGU') f3TertulisCount++;

        if (r.statusAnalisa === 'EXACT_MATCH') exact++;
        else if (r.statusAnalisa === 'HIGH_CONFIDENCE') highConf++;
        else if (r.statusAnalisa === 'PERLU_REVIEW') {
          perluReview++;
          anomalies++;
        } else if (r.statusAnalisa === 'ANOMALI') {
          anomali++;
          anomalies++;
        }

        if (r.placementStatus === 'VERIFIED') placementVerified++;
        else placementReview++;

        if (r.isFinalApproved) approved++;
        if (r.is3RoleLengkap) role3Complete++;
        if (nyebrangWilayahCabang(r, indeksWilayah)) lintasWilayah++;
      }
    }

    const dinilai = exact + highConf + anomalies;
    const accuracyRate = dinilai > 0 ? (((exact + highConf) / dinilai) * 100).toFixed(1) : '0';
    const isAllApproved = total > 0 && approved === total;

    const queue = {
      fase1: stageBuckets[1].all.length,
      fase2: stageBuckets[2].all.length,
      fase3: stageBuckets[3].all.length,
      all: stageBuckets[4].all.length,
    };
    const step: 1 | 2 | 3 | 4 = queue.fase1 > 0 ? 1 : queue.fase2 > 0 ? 2 : queue.fase3 > 0 ? 3 : 4;

    const sortedWilayah = Array.from(wilayahSet).sort((a, b) => {
      const numA = parseInt(a.replace(/\D/g, ''), 10) || 0;
      const numB = parseInt(b.replace(/\D/g, ''), 10) || 0;
      return numA - numB;
    });

    return {
      stageBuckets,
      wilayahList: sortedWilayah,
      stats: {
        total,
        unanalysed: rows.length - total,
        exact,
        highConf,
        anomalies,
        perluReview,
        anomali,
        placementReview,
        placementVerified,
        approved,
        role3Complete,
        lintasWilayah,
        accuracyRate,
        isAllApproved,
      },
      phaseState: {
        fase1Done: total > 0 && f1ApprovedCount === total,
        fase2Done: total > 0 && f2ApprovedCount === total,
        // Baris yang Fase 3-nya memang tidak dihitung mesin (Mapping Role dilepas)
        // sudah selesai menurut definisi, bukan tertunda selamanya.
        fase3Done: total > 0 && f3ApprovedCount + f3DilewatiCount === total,
        dilewati3: f3DilewatiCount,
        // Fase yang belum PERNAH ditulis ke baris tidak boleh disetujui: grid menampilkan
        // kolom Fase 2 dari kandidat master (`f2Aktif`), jadi layarnya bisa tampak penuh
        // padahal field barisnya masih kosong — menyetujui tanpa menjalankan fasenya
        // itulah yang dulu mengisi Data Final dengan puluhan ribu tanda "-".
        // Gerbangnya "nol baris tertulis", bukan "semua baris tertulis": sebagian kelurahan
        // memang tidak punya cabang, dan itu ditahan satu per satu di pintu Data Final.
        fase2Tertulis: total > 0 && f2TertulisCount > 0,
        fase3Tertulis: total > 0 && (f3TertulisCount > 0 || f3DilewatiCount > 0),
        queue,
        step,
        locked: {
          fase1: queue.fase1 === 0,
          fase2: queue.fase2 === 0,
          fase3: queue.fase3 === 0,
          all: queue.all === 0,
        } as Record<'all' | 'fase1' | 'fase2' | 'fase3', boolean>,
      },
    };
  }, [rows, indeksWilayah]);

  const { wilayahList, stats, phaseState, stageBuckets } = rowAnalytics;

  // Auto-reset selectedWilayah bila nilai tersimpan (sessionStorage) sudah tidak ada
  // di wilayahList saat ini — mencegah 0 baris tampil setelah data berganti/di-reset.
  React.useEffect(() => {
    if (selectedWilayah !== 'ALL' && !wilayahList.includes(selectedWilayah)) {
      setSelectedWilayah('ALL');
    }
  }, [wilayahList, selectedWilayah, setSelectedWilayah]);

  // Auto-reset innerTab ke BERES bila MANUAL kosong dan BERES ada isinya — butuh
  // `stageTab`, jadi efeknya di bawah deklarasinya.

  // Tab aktif mengikuti fase yang sedang punya antrean kerja
  const viewTab = phaseState.locked[activeSubTab]
    ? (['fase1', 'fase2', 'fase3', 'all'][phaseState.step - 1] as 'all' | 'fase1' | 'fase2' | 'fase3')
    : activeSubTab;

  const stageTab: 1 | 2 | 3 | 4 = viewTab === 'fase1' ? 1 : viewTab === 'fase2' ? 2 : viewTab === 'fase3' ? 3 : 4;

  React.useEffect(() => {
    const b = stageBuckets[stageTab];
    if (innerTab === 'MANUAL' && b.manual.length === 0 && b.beres.length > 0) {
      setInnerTab('BERES');
    }
  }, [stageBuckets, stageTab, innerTab, setInnerTab]);

  // Jumlah per inner tab pada fase yang sedang dibuka (instan O(1) dari stageBuckets)
  const hitunganInner = useMemo(() => {
    const b = stageBuckets[stageTab];
    return { manual: b.manual.length, beres: b.beres.length };
  }, [stageBuckets, stageTab]);

  // Filtered rows (Hanya memproses subset stage yang aktif — 10x-20x lebih cepat).
  // Sengaja TANPA sortir: urutan kepala tabel dikerjakan `useFilterSort` di bawah
  // supaya hasil saringan (urutan masuk) bisa dipakai bersama dengan hasil tampil.
  const barisDasar = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const sourceRows = innerTab === 'MANUAL' ? stageBuckets[stageTab].manual : stageBuckets[stageTab].beres;

    return sourceRows.filter((r) => {
      if (r.kategori !== 'TIDAK_ANALISA' && selectedWilayah !== 'ALL' && r.wilayah !== selectedWilayah) return false;
      if (statusFilter === 'ANOMALI' && r.statusAnalisa !== 'ANOMALI' && r.statusAnalisa !== 'PERLU_REVIEW') return false;
      if (statusFilter === 'EXACT_MATCH' && r.statusAnalisa !== 'EXACT_MATCH') return false;
      if (statusFilter === 'HIGH_CONFIDENCE' && r.statusAnalisa !== 'HIGH_CONFIDENCE') return false;
      if (statusFilter === 'PENEMPATAN_REVIEW' && r.placementStatus === 'VERIFIED') return false;
      // Predikat yang sama dengan gerbang setujui massal: baris yang tertahan di sana
      // persis baris yang muncul di sini, tanpa angka kedua yang bisa menyimpang.
      if (statusFilter === 'LINTAS_PROVINSI' && !nyebrangWilayahCabang(r, indeksWilayah)) return false;
      if (statusFilter === 'F1_FALLBACK' && r.placementStatus !== 'FALLBACK') return false;
      if (statusFilter === 'F1_BEDA' && r.statusPten !== 'DIFFERENT') return false;
      if (statusFilter === 'F1_TIDAK_ANALISA' && r.kategori !== 'TIDAK_ANALISA') return false;

      if (q) {
        const match =
          String(r.no).includes(q) ||
          r.kotaPten?.toLowerCase().includes(q) ||
          r.groupKota?.toLowerCase().includes(q) ||
          r.provinsi?.toLowerCase().includes(q) ||
          r.kodePosPten?.includes(q) ||
          r.kodePosKelurahan?.includes(q) ||
          r.kelurahan?.toLowerCase().includes(q) ||
          r.kecamatan?.toLowerCase().includes(q) ||
          r.wilayah?.toLowerCase().includes(q) ||
          r.sandiCabang?.toLowerCase().includes(q) ||
          r.branchCode?.toLowerCase().includes(q) ||
          r.namaOutlet?.toLowerCase().includes(q) ||
          r.organisasiTujuan?.toLowerCase().includes(q) ||
          r.alamat?.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [stageBuckets, stageTab, innerTab, selectedWilayah, statusFilter, deferredSearch, indeksWilayah]);

  const definisiKolom = useMemo(() => buatDefinisiKolomGrid(kotaKodePosDari), [kotaKodePosDari]);
  const definisiUntuk = useMemo(
    () => Object.fromEntries(definisiKolom.map((d) => [d.kunci, d])) as Record<KolomGrid, DefinisiKolomFilter<AnalystRow>>,
    [definisiKolom]
  );
  const fs = useFilterSort('analyst', definisiKolom, barisDasar);
  const filteredRows = fs.baris;

  /** Klik nama kolom: balik arah / ganti kolom, lalu mulai lagi dari halaman 1. */
  const urutkanKolom = (kolom: KolomGrid) => {
    fs.gantiUrut(kolom);
    setPage(1);
  };
  const pasangSaringan = (kolom: KolomGrid, nilai: string[]) => {
    fs.setNilaiKolom(kolom, nilai);
    setPage(1);
  };

  /** Kepala tabel: teks kolom = tombol sortir (ikon panah), corong = popover daftar nilai ala Excel. */
  const thSort = (
    kolom: KolomGrid,
    label: string,
    gaya?: React.CSSProperties,
    attrs?: { rowSpan?: number; colSpan?: number; title?: string }
  ) => (
    <ThFilter
      label={label}
      definisi={definisiUntuk[kolom]}
      sumber={barisDasar}
      semuaDefinisi={definisiKolom}
      saringSemua={fs.saring}
      urutKolom={fs.urut.kolom}
      urutNaik={fs.urut.naik}
      onUrut={() => urutkanKolom(kolom)}
      terpilih={fs.saring[kolom] ?? []}
      onTerapkan={(nilai) => pasangSaringan(kolom, nilai)}
      gayaSel={{ ...gaya, cursor: 'pointer' }}
      rowSpan={attrs?.rowSpan}
      colSpan={attrs?.colSpan}
      title={attrs?.title}
    />
  );

  // Pagination calculation
  const totalPages = pageSize === 'ALL' ? 1 : Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const paginatedRows = useMemo(() => {
    if (pageSize === 'ALL') return filteredRows;
    const start = (page - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, page, pageSize]);

  // Windowing: "Semua" pada puluhan ribu baris hanya boleh memasukkan baris
  // yang terlihat ke DOM, sisanya diwakili dua <tr> spacer.
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  // Tab Fase 2/3 menampilkan KARTU kandidat (tinggi tak seragam).
  // Windowing diaktifkan mulai dari 20 baris agar DOM selalu ringan dan responsif.
  const tabKartu = activeSubTab === 'fase2' || activeSubTab === 'fase3';
  // Fase 2 sudah pernah dijalankan? `fase2Status` hanya ditulis engine saat fase itu
  // selesai, jadi keberadaannya = bukti run, bukan tebakan. `some` berhenti di baris
  // pertama yang kena, jadi biayanya tetap ringan walau 83 ribu baris.
  const fase2SudahJalan = useMemo(() => {
    for (let i = 0; i < rows.length; i++) if (rows[i].fase2Status) return true;
    return false;
  }, [rows]);
  const win = useVirtualWindow({
    containerRef: tableScrollRef,
    itemCount: paginatedRows.length,
    minRowsToWindow: tabKartu ? 20 : 50,
    fallbackRowHeight: tabKartu ? 180 : 44,
    overscan: tabKartu ? 6 : 8,
  });
  const renderedRows = win.active ? paginatedRows.slice(win.start, win.end) : paginatedRows;
  const rowOffset = win.active ? win.start : 0;

  // ── N3: pilihan & aksi massal ──────────────────────────────────────────────
  // "Pilih semua" = baris pada HALAMAN yang sedang tampil (sudah lewat filter,
  // pencarian, dan paginasi) — bukan seluruh isi database, supaya aksi massal tidak
  // diam-diam menyentuh puluhan ribu baris yang tidak dilihat operator.
  const kunciTab = `${viewTab}|${innerTab}`;
  const terpilih = useMemo(
    () => (pilihan.tab === kunciTab ? new Set(pilihan.ids) : new Set<string>()),
    [pilihan, kunciTab]
  );
  const simpanPilihan = (ids: string[]) => {
    const nilai = { tab: kunciTab, ids };
    setPilihan(nilai);
    try {
      sessionStorage.setItem('tampilan.analyst.terpilih', JSON.stringify(nilai));
    } catch {
      /* mode privat penuh/diblokir: pilihan tetap jalan selama menu ini terbuka */
    }
  };
  const toggleTerpilih = (id: string) => {
    const baru = new Set(terpilih);
    if (baru.has(id)) baru.delete(id);
    else baru.add(id);
    simpanPilihan(Array.from(baru));
  };
  const semuaHalamanTerpilih =
    paginatedRows.length > 0 && paginatedRows.every((r) => terpilih.has(r.id));
  const gantiPilihanSemua = () =>
    simpanPilihan(semuaHalamanTerpilih ? [] : paginatedRows.map((r) => r.id));
  // Aksi massal hanya memakai id yang memang ada di halaman ini; pilihan dari tab atau
  // halaman lain diabaikan, jadi tidak perlu efek pembersih dan tidak ada risiko aksi
  // menyasar baris yang tidak dilihat operator.
  const barisTerpilih = useMemo(
    () => paginatedRows.filter((r) => terpilih.has(r.id)),
    [paginatedRows, terpilih]
  );

  // Kolom yang disetujui harus sama persis dengan tombol per baris di tab ini.
  const setujuiTerpilih = () => {
    const ids = barisTerpilih.map((r) => r.id);
    if (innerTab === 'MANUAL') {
      // Sama dengan tombol per baris di tab manual: "setujui" = beres, baris pindah ke
      // tab Berhasil Dianalisa; persetujuan fase masih langkah terpisah.
      onBersihkanManual(ids);
      setInnerTab('BERES');
      setPage(1);
      showToast(`${ids.length.toLocaleString('id-ID')} baris ditandai selesai — cek di tab sebelah kiri, lalu "Setujui Fase".`, 'info');
    } else {
      const patch: Partial<AnalystRow> =
        viewTab === 'fase1' ? { fase1Approved: true }
        : viewTab === 'fase2' ? { fase2Approved: true }
        : viewTab === 'fase3' ? { fase3Approved: true }
        : { isFinalApproved: true };
      onPatchMassal(ids, patch);
      showToast(`${ids.length.toLocaleString('id-ID')} baris terpilih disetujui untuk fase ini.`);
    }
    simpanPilihan([]);
  };
  const revisiTerpilih = () => {
    const ids = barisTerpilih.map((r) => r.id);
    onPatchMassal(ids, { perluManual: true });
    showToast(`${ids.length.toLocaleString('id-ID')} baris dikembalikan ke antrean manual.`);
    setKonfirmasiRevisiMassal(false);
    simpanPilihan([]);
  };
  // Kota berbeda di antara baris terpilih. Override kota berlaku untuk SELURUH kelurahan
  // satu kota (memang begitu mesinnya), jadi modal dibuka untuk kota pertama — sisanya
  // harus dipilih ulang satu per satu, dan itu dinyatakan lewat label tombol + toast ini.
  const kotaTerpilih = useMemo(
    () => Array.from(new Set(barisTerpilih.map((r) => (r.groupKota || r.kotaPten || '').trim()).filter(Boolean))),
    [barisTerpilih]
  );
  const gantiKotaTerpilih = () => {
    const masterCity = kotaTerpilih[0] || '';
    if (!masterCity) {
      showToast('Baris terpilih belum punya nama kota master — tidak ada yang bisa diganti.');
      return;
    }
    const barisKotaIni = barisTerpilih.filter((r) => (r.groupKota || r.kotaPten || '').trim() === masterCity);
    const k = cityMatchKey(masterCity);
    const ptenKota = overrideDrafts[k] || cityOverrides[k] || barisKotaIni[0]?.kotaPten || masterCity;
    const ptenKodePos = Array.from(
      new Set(ptenList.filter((p) => p.kotaPten === ptenKota).map((p) => String(p.kodePosPten || '').trim()).filter(Boolean))
    );
    setOverrideModal({ masterCity, masterRows: masterRowsForCity(masterCity), ptenKota, ptenKodePos });
    if (kotaTerpilih.length > 1) {
      showToast(`Modal terbuka untuk ${kapital(masterCity)} (${barisKotaIni.length} baris). ${kotaTerpilih.length - 1} kota lain di pilihan ini perlu diganti satu per satu.`, 'info');
    }
  };

  // C2d: kandidat Fase 2 dihitung PER BARIS (kelurahan), bukan per kota — dulu satu kota
  // = satu daftar kandidat sehingga semua kelurahan di kota itu melihat cabang yang sama.
  const fase2Recs = useMemo(() => {
    const m = new Map<string, { rec: RecommendationResult | null; target: TargetRow }>();
    if (!masterIndex) return m;
    // Kartu tidak ditampilkan sebelum Fase 2 selesai → jangan bayar mesinnya
    // (±10 ms/baris) untuk sesuatu yang sedang tidak dilihat operator.
    if (activeSubTab === 'fase2' && !fase2SudahJalan) return m;
    let cache = cacheRecFase2.get(masterIndex);
    if (!cache) {
      cache = new Map();
      cacheRecFase2.set(masterIndex, cache);
    }
    renderedRows.forEach((r) => {
      if (r.kategori === 'TIDAK_ANALISA') return;
      const target = targetFromAnalystRow(r);
      const kunci = kunciFase2(r);
      let rec: RecommendationResult | null | undefined = cache.get(kunci);
      if (rec === undefined) {
        try {
          rec = findClosestMasterRecommendation(target, masterIndex);
        } catch {
          rec = null;
        }
        cache.set(kunci, rec);
      }
      m.set(r.id, { rec, target });
    });
    return m;
  }, [renderedRows, masterIndex, activeSubTab, fase2SudahJalan]);

  // ── Kolom Fase 2 diisi dari kandidat AKTIF baris itu ─────────────────────────
  // Run Fase 2 atas puluhan ribu baris butuh menitan; selama run itu belum selesai
  // (atau tab di-reload di tengah jalan) field baris masih kosong padahal kartunya
  // sudah menampilkan Pilihan 1. Kolom dibaca dari kandidat yang sama, memakai
  // rumus tulis yang sama (`paketFase2DariMaster`), jadi layar dan berkas bicara
  // bahasa yang sama dan operator tidak perlu menekan "Gunakan Cabang Ini".
  const f2Aktif = useMemo(() => {
    const map = new Map<string, ReturnType<typeof paketFase2DariMaster>>();
    if (!masterIndex) return map;
    renderedRows.forEach((r) => {
      if (r.kategori === 'TIDAK_ANALISA') return;
      const entry = fase2Recs.get(r.id);
      const cands = entry?.rec?.candidates || [];
      if (!cands.length) return;
      const audit = entry!.rec!.userPrefilledAudit;
      const rankAktif =
        fase2Choice[r.id] || (audit?.matchedRank && audit.matchedRank <= 3 ? audit.matchedRank : 1);
      const cand = cands.find((c) => c.rank === rankAktif) || cands[0];
      map.set(r.id, paketFase2DariMaster(cand.master, wilayahSettings));
    });
    return map;
  }, [renderedRows, fase2Recs, fase2Choice, wilayahSettings, masterIndex]);

  // Pre-computed Role Matches untuk baris aktif Fase 3 (menjamin 60 FPS saat scrolling di Fase 3)
  const fase3TopRolesMap = useMemo(() => {
    const map = new Map<string, RoleMatchScored[]>();
    if (viewTab !== 'fase3' || !renderedRows.length || !roleMappingList.length) return map;
    renderedRows.forEach((r) => {
      // Baris yang Fase 3-nya dilewati tidak boleh dihitung kandidatnya: kandidat itu
      // bukan hasil mesin dan tidak boleh appearing sebagai sesuatu untuk disetujui.
      if (r.fase3Dilewati) return;
      const activeBranchCode = r.branchCode || f2Aktif.get(r.id)?.branchCode || '';
      const activeMaster = masterByBranchCode.get(String(activeBranchCode).trim());
      const topRoles = findTopRoleMatchesByLocation(activeMaster, targetFromAnalystRow(r), roleMappingList, masterRows, 3);
      map.set(r.id, topRoles);
    });
    return map;
  }, [renderedRows, viewTab, f2Aktif, masterByBranchCode, roleMappingList, masterRows]);

  useEffect(() => {
    tableScrollRef.current?.scrollTo({ top: 0 });
  }, [page, pageSize, selectedWilayah, statusFilter, viewTab, innerTab, fs.urut.kolom, fs.urut.naik, fs.saring, deferredSearch]);

  // Export Multi-Sheet per Wilayah (W01 - W17). Kolom diambil dari JUDUL_KOLOM_ANALYST
  // supaya lembar per wilayah dan lembar SEMUA_DATA tidak bisa punya kolom berbeda.
  const handleExportExcel = () => {
    try {
      const wb = XLSX.utils.book_new();
      // Baris "TIDAK_ANALISA" bukan keluaran engine, jadi tidak ikut lembar mana pun.
      const keluaran = rows.filter((r) => r.kategori !== 'TIDAK_ANALISA');
      if (keluaran.length === 0) {
        notify('Belum ada hasil analisa untuk diunduh — semua baris masih berstatus TIDAK ANALISA.', 'warning');
        return;
      }

      const wilayahMap = new Map<string, AnalystRow[]>();
      keluaran.forEach((r) => {
        const wKey = formatWilayahCode(r.wilayah || 'W01');
        if (!wilayahMap.has(wKey)) wilayahMap.set(wKey, []);
        wilayahMap.get(wKey)!.push(r);
      });

      const sortedKeys = Array.from(wilayahMap.keys()).sort((a, b) => {
        const numA = parseInt(a.replace(/\D/g, ''), 10) || 0;
        const numB = parseInt(b.replace(/\D/g, ''), 10) || 0;
        return numA - numB;
      });

      sortedKeys.forEach((wKey) => {
        const groupRows = wilayahMap.get(wKey)!;
        const exportData = groupRows.map((r, idx) => barisKeExcelAnalyst(r, idx + 1));
        const ws = XLSX.utils.json_to_sheet(exportData, { header: JUDUL_KOLOM_ANALYST });
        applyStandardSheetStyle(ws, JUDUL_KOLOM_ANALYST, exportData.length);
        XLSX.utils.book_append_sheet(wb, ws, wKey);
      });

      const allExport = keluaran.map((r, idx) => barisKeExcelAnalyst(r, idx + 1));
      const wsAll = XLSX.utils.json_to_sheet(allExport, { header: JUDUL_KOLOM_ANALYST });
      applyStandardSheetStyle(wsAll, JUDUL_KOLOM_ANALYST, allExport.length);
      XLSX.utils.book_append_sheet(wb, wsAll, 'SEMUA_DATA');

      XLSX.writeFile(wb, `Laporan_Final_Data_Analyst_${tanggalBerkas()}.xlsx`);
      const diluar = rows.length - keluaran.length;
      notify(
        `${keluaran.length.toLocaleString('id-ID')} baris diunduh ke ${wilayahMap.size + 1} lembar (SEMUA_DATA + per wilayah)` +
          `${diluar > 0 ? `, ${diluar.toLocaleString('id-ID')} baris TIDAK ANALISA tidak ikut` : ''}.`,
        'success'
      );
    } catch (e: any) {
      notify('Gagal mengekspor berkas Excel: ' + e.message, 'error');
    }
  };

  const handleExportPdf = () => {
    const result = exportAnalystExecutivePdf({ rows, stats: { total: stats.total, exact: stats.exact, highConf: stats.highConf, anomalies: stats.anomalies, approved: stats.approved, role3Complete: stats.role3Complete, accuracyRate: stats.accuracyRate }, wilayahCount: wilayahList.length, catatanSumber });
    if (result.success) {
      showToast(`Berhasil mengunduh laporan PDF: ${result.filename}`);
    } else {
      notify('Gagal membuat dokumen PDF: ' + result.error, 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', paddingBottom: '2rem' }}>
      {/* B1: "KOTA X" + "KABUPATEN X" sengaja satu grup — dilaporkan, tidak dibiar diam */}
      {(coverage?.mergedCities?.length || 0) > 0 && (
        <details style={{ background: '#fff8ec', border: '1px solid #f2d9a8', borderRadius: '6px', padding: '0.6rem 1rem' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700, color: '#8a5a00', fontSize: '0.86rem' }}>
            {coverage!.mergedCities.length} nama kota kembar digabung — &ldquo;KOTA X&rdquo; dan
            &ldquo;KABUPATEN X&rdquo; masuk satu grup analisa
          </summary>
          <p style={{ fontSize: '0.76rem', color: '#6b5836', margin: '0.5rem 0 0.4rem' }}>
            Nama kota dibandingkan tanpa kata KOTA/KABUPATEN, jadi daerah bernama sama diperlakukan sebagai satu
            kota PTEN. Angka = jumlah baris kode pos pada grup itu (nama diambil dari versi Kabupaten).
          </p>
          {/* Daftar berkolom rata: dulu nama+angka dialirkan inline sehingga angkanya jatuh di
              posisi acak dari baris ke baris dan tidak bisa dibaca cepat. */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
              gap: '0.15rem 1.1rem',
              borderTop: '1px solid #f2d9a8',
              paddingTop: '0.4rem',
            }}
          >
            {[...coverage!.mergedCities]
              .sort((a, b) => b.rows - a.rows || a.kabupaten.localeCompare(b.kabupaten, 'id'))
              .map((c) => (
                <div
                  key={c.kabupaten}
                  title={`${kapital(c.kota)} + ${kapital(c.kabupaten)}`}
                  style={{ display: 'flex', alignItems: 'baseline', gap: '0.4rem', fontSize: '0.76rem', color: '#6b5836', minWidth: 0 }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {kapital(c.kabupaten.replace(/^(KABUPATEN|KAB)\s+/i, ''))}
                  </span>
                  <span style={{ flex: 1, borderBottom: '1px dotted #e4cfa4', transform: 'translateY(-3px)' }} />
                  <strong style={{ fontFamily: 'var(--font-mono)', color: '#8a5a00', fontVariantNumeric: 'tabular-nums' }}>
                    {c.rows.toLocaleString('id-ID')}
                  </strong>
                </div>
              ))}
          </div>
        </details>
      )}

      {/* G3: Baris dilewati karena sudah ada di Final Data (Analisis Inkremental) */}
      {(coverage?.skippedFinalRows || 0) > 0 && (
        <details style={{ background: '#e8f7f5', border: '1px solid #b7ebe4', borderRadius: '6px', padding: '0.6rem 1rem' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700, color: '#166534', fontSize: '0.86rem' }}>
            {coverage!.skippedFinalRows.toLocaleString('id-ID')} baris dilewati — data kelurahan sudah berstatus Final (analisis inkremental)
          </summary>
          <p style={{ fontSize: '0.78rem', color: '#15803d', margin: '0.5rem 0' }}>
            Baris berikut tidak dianalisa ulang karena kombinasi kode pos &amp; kelurahan sudah masuk ke Data Final:
          </p>
          <p style={{ fontSize: '0.76rem', color: '#15803d', margin: '0 0 0.2rem', lineHeight: 1.7 }}>
            {coverage!.skippedFinalSamples?.slice(0, 15).map((s, idx) => (
              <span key={idx} style={{ display: 'inline-block', marginRight: '0.85rem', whiteSpace: 'nowrap' }}>
                {kapital(s.kelurahan)} ({s.kodePos} - {kapital(s.kota)})
              </span>
            ))}
            {(coverage!.skippedFinalSamples?.length || 0) > 15 && <span>...dan lainnya</span>}
          </p>
        </details>
      )}


      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* 1b. LAPORAN CAKUPAN KODEPOS → FASE 1 (kenapa jumlah bisa ≠ master)        */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {coverage && coverage.unmappedCities.length > 0 && (
        <details
          style={{ background: '#fff8ec', border: '1px solid #f2d9a8', borderRadius: '6px', padding: '0.75rem 1rem' }}
          open
        >
          <summary style={{ cursor: 'pointer', fontWeight: 700, color: '#8a5a00', fontSize: '0.86rem' }}>
            Cakupan KodePos → Fase 1: {coverage.resultRows.toLocaleString('id-ID')} dari{' '}
            {coverage.kodePosTotal.toLocaleString('id-ID')} baris masuk ({coverage.unmappedCities.length} kota,{' '}
            {(coverage.kodePosTotal - coverage.kodePosMapped).toLocaleString('id-ID')} baris tidak masuk)
          </summary>
          <p style={{ fontSize: '0.78rem', color: '#6b5836', margin: '0.5rem 0' }}>
            Baris kodepos hanya masuk bila kotanya ada di data PTEN. Pilih kota PTEN yang cocok lalu klik Setujui —
            seluruh baris kota itu ikut dianalisa ulang.
          </p>
          <div style={{ maxHeight: '240px', overflowY: 'auto', border: '1px solid #f0e2c2', borderRadius: '4px' }}>
            <table className="modern-table" style={{ width: '100%', fontSize: '0.75rem' }}>
              <thead style={{ position: 'sticky', top: 0, background: '#fdf3e0' }}>
                <tr>
                  <th style={{ textAlign: 'left' }}>Kota / Kabupaten (di master KodePos)</th>
                  <th style={{ textAlign: 'center', width: '90px' }}>Kode Pos</th>
                  <th style={{ textAlign: 'left', width: '160px' }}>Provinsi</th>
                  <th style={{ textAlign: 'right', width: '70px' }}>Baris</th>
                  <th style={{ textAlign: 'left', minWidth: '320px' }}>Kota / Kabupaten (di PTEN)</th>
                </tr>
              </thead>
              <tbody>
                {coverage.unmappedCities.map((c) => {
                  const ck = cityMatchKey(c.city);
                  const draft = overrideDrafts[ck] || '';
                  return (
                    <tr key={c.city}>
                      <td style={{ fontWeight: 600 }}>{kapital(c.city)}</td>
                      <td style={{ textAlign: 'center' }}>{c.sampleKodePos}</td>
                      <td>{kapital(c.provinsi)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{c.rows.toLocaleString('id-ID')}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <PtenCityPicker
                            options={ptenKotaOptions}
                            value={draft}
                            disabled={isProcessing || !onApproveCityOverride}
                            onChange={(kota) => setOverrideDrafts((prev) => ({ ...prev, [ck]: kota }))}
                          />
                          <button
                            type="button"
                            onClick={() => openOverrideModal(c.city)}
                            disabled={isProcessing || !draft || !onApproveCityOverride}
                            style={{
                              flexShrink: 0,
                              padding: '0.32rem 0.7rem',
                              fontSize: '0.73rem',
                              fontWeight: 700,
                              border: 'none',
                              borderRadius: '4px',
                              background: draft ? '#0ab39c' : '#d5dce8',
                              color: '#fff',
                              cursor: draft && !isProcessing ? 'pointer' : 'not-allowed',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Setujui
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {/* Override yang sudah bekerja (kotanya kini terpetakan) tidak ditampilkan lagi
                    di sini — daftar ini khusus kota yang MASIH tidak ada padanannya di PTEN. */}
                {Object.entries(cityOverrides)
                  .filter(([key]) => coverage.unmappedCities.some((c) => cityMatchKey(c.city) === key))
                  .map(([key, ptenKota]) => {
                  const ringkas = cityRowSummary.get(key);
                  const masterName = ringkas?.name || key;
                  const draft = overrideDrafts[key] || ptenKota;
                  return (
                    <tr key={`ov-${key}`} style={{ background: '#f0faf7' }}>
                      <td style={{ fontWeight: 600 }}>
                        {kapital(masterName)}
                        <span style={{ marginLeft: '0.4rem', fontSize: '0.66rem', fontWeight: 700, color: '#0ab39c' }}>TERSIPAH</span>
                      </td>
                      <td style={{ textAlign: 'center' }}>{ringkas?.kodePos || ''}</td>
                      <td>{kapital(ringkas?.provinsi)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{(ringkas?.count || 0).toLocaleString('id-ID')}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <PtenCityPicker
                            options={ptenKotaOptions}
                            value={draft}
                            disabled={isProcessing || !onApproveCityOverride}
                            onChange={(kota) => setOverrideDrafts((prev) => ({ ...prev, [key]: kota }))}
                          />
                          <button
                            type="button"
                            onClick={() => openOverrideModal(masterName)}
                            disabled={isProcessing || !draft || !onApproveCityOverride}
                            style={{
                              flexShrink: 0,
                              padding: '0.32rem 0.7rem',
                              fontSize: '0.73rem',
                              fontWeight: 700,
                              border: 'none',
                              borderRadius: '4px',
                              background: draft && draft !== ptenKota ? '#0ab39c' : '#405189',
                              color: '#fff',
                              cursor: draft && !isProcessing ? 'pointer' : 'not-allowed',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Revisi
                          </button>
                          {onRemoveCityOverride && (
                            <button
                              type="button"
                              onClick={() => !isProcessing && onRemoveCityOverride(key)}
                              disabled={isProcessing}
                              title="Batalkan pemetaan — kota kembali ke belum terpetakan"
                              style={{
                                flexShrink: 0,
                                padding: '0.32rem 0.55rem',
                                fontSize: '0.73rem',
                                border: '1px solid #d5dce8',
                                borderRadius: '4px',
                                background: '#fff',
                                color: '#878a99',
                                cursor: isProcessing ? 'wait' : 'pointer',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              Batalkan
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* 1c. LAPORAN CAKUPAN ARAH PTEN (patokannya Master PTEN, bukan kodepos)      */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {coverage && coverage.ptenRowsSisa > 0 && (
        <details className="ar-cakupan-pten" open>
          <summary>
            Cakupan PTEN → KodePos: {coverage.ptenRowsTerpakai.toLocaleString('id-ID')} dari{' '}
            {coverage.ptenRowsTotal.toLocaleString('id-ID')} baris Master PTEN terpakai —{' '}
            {coverage.ptenRowsSisa.toLocaleString('id-ID')} blok tanpa padanan di{' '}
            {(coverage.sisaBlokPtenKota || []).length} kota masuk antrean &quot;Perlu Analisa Manual&quot;
          </summary>
          <p>
            Patokannya PTEN: tiap barisnya wajib selesai — dapat kelurahan, atau muncul di sini. Blok
            di bawah tidak dimiliki satu pun kelurahan di kota yang sama, jadi ia tidak akan pernah
            masuk Data Final dan tetap berstatus &quot;Belum digunakan&quot; di menu Data PTEN.
          </p>
          <div className="ar-cakupan-pten-gulung">
            <table className="modern-table" style={{ width: '100%', fontSize: '0.75rem' }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Kota / Kabupaten (di PTEN)</th>
                  <th style={{ textAlign: 'center', width: '140px' }}>Contoh blok</th>
                  <th style={{ textAlign: 'right', width: '90px' }}>Blok tersisa</th>
                </tr>
              </thead>
              <tbody>
                {(coverage.sisaBlokPtenKota || []).map((c) => (
                  <tr key={c.city}>
                    <td style={{ fontWeight: 600 }}>{kapital(c.city)}</td>
                    <td style={{ textAlign: 'center' }}>{c.sampleKodePos || '-'}</td>
                    <td className="ar-cakupan-pten-angka">{c.rows.toLocaleString('id-ID')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* 2. SMART ACTION CONTROLS & DECISION TOOLBAR                              */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      <div
        className="glass-card"
        style={{
          background: '#ffffff',
          border: '1px solid #e9ebec',
          borderRadius: '6px',
          padding: '0.9rem 1.25rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.85rem',
          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        }}
      >
        {/* Left: Re-run & Approval Buttons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={onReRunAll}
            disabled={isProcessing}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.45rem 0.85rem', fontSize: '0.78rem' }}
            title="Jalankan ulang seluruh analisa 3 fase dari data master"
          >
            <RotateCcw size={13} />
            <span>Ulangi Analisa Total</span>
          </button>

          {stats.anomalies > 0 && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={onReRunAnomaliesOnly}
              disabled={isProcessing}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.45rem 0.85rem',
                fontSize: '0.78rem',
                color: '#f7b84b',
                borderColor: 'rgba(247, 184, 75, 0.4)',
                background: 'rgba(247, 184, 75, 0.06)',
              }}
              title="Hanya analisa ulang baris data yang belum cocok / anomali"
            >
              <Zap size={13} />
              <span>Ulangi yang Salah Saja ({stats.anomalies})</span>
            </button>
          )}


        </div>

        {/* Right: Export Button */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={handleExportPdf}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.45rem 0.95rem', fontSize: '0.8rem', color: '#405189', borderColor: '#405189' }}
          >
            <FileText size={15} />
            <span>Ekspor PDF Executive</span>
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={handleExportExcel}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.45rem 0.95rem', fontSize: '0.8rem', color: '#0ab39c', borderColor: '#0ab39c' }}
          >
            <FileSpreadsheet size={15} />
            <span>Ekspor Excel Multi-Sheet</span>
          </button>
        </div>
      </div>

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* 3. SUB-TAB BAR & FILTERS                                                  */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      <div className="glass-card" style={{ padding: '1rem 1.25rem' }}>
        {/* Sequential Review Step Banner */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            padding: '0.55rem 0.9rem',
            marginBottom: '0.75rem',
            borderRadius: '6px',
            fontSize: '0.78rem',
            fontWeight: 600,
            background: phaseState.step === 4 ? '#e8f7f5' : '#eef1f4',
            color: phaseState.step === 4 ? '#0ab39c' : '#405189',
            border: `1px solid ${phaseState.step === 4 ? '#b7ebe4' : '#dce4f5'}`,
          }}
        >
          {phaseState.step === 4 ? <CheckCircle2 size={15} /> : <Lock size={14} />}
          <span>
            {phaseState.step === 1 && 'Langkah 1 dari 4 — Sedang mereview Fase 1 (PTEN & Kode Pos). Klik "Setujui Fase 1" untuk membuka Fase 2.'}
            {phaseState.step === 2 && (phaseState.dilewati3 > 0
              ? 'Langkah 2 — Sedang mereview Fase 2 (Wilayah & Cabang). Klik "Setujui Fase 2" untuk membuka Data Final; Fase 3 dilewati karena Mapping Role tidak diikutkan.'
              : 'Langkah 2 — Sedang mereview Fase 2 (Wilayah & Cabang). Klik "Setujui Fase 2" untuk membuka Fase 3.')}
            {phaseState.step === 3 && 'Langkah 3 — Sedang mereview Fase 3 (Mapping Role & Wondr). Klik "Setujui Fase 3" untuk membuka Data Final.'}
            {phaseState.step === 4 && 'Seluruh fase telah disetujui — Data Final terbuka untuk review akhir, persetujuan final, dan ekspor.'}
          </span>
        </div>

        {/* Sumber yang dipakai run ini ditulis apa adanya: hasil tanpa Fase 3 harus bisa
            dibedakan dari hasil lengkap kalau berkasnya dibaca ulang nanti. */}
        {catatanSumber && (
          <div className="kesiapan-arti" style={{ margin: '-0.35rem 0 0.75rem' }}>
            {catatanSumber}
            {phaseState.dilewati3 > 0 && ` ${phaseState.dilewati3.toLocaleString('id-ID')} baris bertanda "Fase 3 dilewati".`}
          </div>
        )}

        {phaseState.step <= 3 && (
          <div style={{ margin: '-0.35rem 0 0.75rem', fontSize: '0.72rem', color: '#878a99' }}>
            Salah data? Perbaiki di menu Data Master lalu jalankan ulang fase ini — di sini hanya ada Setujui dan Revisi, tidak ada edit field.
          </div>
        )}

        {/* Navigation Sub-Tabs */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem', borderBottom: '1px solid #e9ebec', paddingBottom: '0.65rem' }}>
          <div className="nav-tabs">
            {([
              { key: 'fase1', label: '📍 1. Review Fase 1 (PTEN & Kode Pos)', done: phaseState.fase1Done, n: phaseState.queue.fase1 },
              { key: 'fase2', label: '🏢 2. Review Fase 2 (Kanwil & Master Cabang)', done: phaseState.fase2Done, n: phaseState.queue.fase2 },
              { key: 'fase3', label: phaseState.dilewati3 > 0 ? '👥 3. Fase 3 (Mapping Role dilewati)' : '👥 3. Review Fase 3 (Mapping Role & Wondr)', done: phaseState.fase3Done, n: phaseState.queue.fase3 },
              { key: 'all', label: '📑 4. Data Final (Semua Atribut)', done: stats.isAllApproved, n: phaseState.queue.all },
            ] as const).map((tab) => {
              const locked = phaseState.locked[tab.key];
              const active = viewTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  className={`nav-tab-btn ${active ? 'active' : ''}`}
                  onClick={() => !locked && setActiveSubTab(tab.key)}
                  disabled={locked}
                  title={locked ? 'Tidak ada data di fase ini — gunakan "Revisi" untuk mengirim baris kembali' : tab.label}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', opacity: locked ? 0.55 : 1, cursor: locked ? 'not-allowed' : 'pointer' }}
                >
                  {tab.done && <Check size={13} color="#0ab39c" />}
                  {locked && <Lock size={12} />}
                  <span>{tab.label}</span>
                  <span
                    style={{
                      marginLeft: '0.15rem',
                      minWidth: '20px',
                      padding: '0.02rem 0.4rem',
                      borderRadius: '999px',
                      fontSize: '0.68rem',
                      fontWeight: 700,
                      background: tab.n > 0 ? 'rgba(240, 101, 72, 0.14)' : 'rgba(10, 179, 156, 0.14)',
                      color: tab.n > 0 ? '#f06548' : '#0ab39c',
                    }}
                  >
                    {tab.n.toLocaleString('id-ID')}
                  </span>
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <div style={{ fontSize: '0.78rem', color: '#878a99' }}>
              Menampilkan <strong style={{ color: '#212529' }}>{filteredRows.length.toLocaleString('id-ID')}</strong> dari{' '}
              {rows.length.toLocaleString('id-ID')} baris
              {fs.jumlahAktif > 0 && ` · ${fs.jumlahAktif} kolom difilter`}
            </div>
            {fs.urut.kolom && (
              <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: '0.73rem' }} onClick={() => { fs.resetUrut(); setPage(1); }} title="Kembalikan urutan seperti saat data masuk">
                <Undo2 size={12} /> Urutan asli
              </button>
            )}
            {fs.jumlahAktif > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: '0.73rem' }} onClick={() => { fs.bersihkanSemua(); setPage(1); }} title="Hapus semua saringan kolom kepala tabel">
                <Undo2 size={12} /> Bersihkan saringan ({fs.jumlahAktif})
              </button>
            )}
          </div>
        </div>

        {/* Filter Toolbar */}
        <div className="filter-toolbar" style={{ marginBottom: '1rem' }}>
          <div className="filter-group" style={{ flex: 1, minWidth: '280px' }}>
            {/* Search Input */}
            <div className="search-input-wrapper" style={{ flex: 1 }}>
              <Search size={14} style={{ position: 'absolute', left: '0.65rem', color: '#878a99' }} />
              <input
                type="text"
                className="search-input"
                style={{ width: '100%', paddingLeft: '2rem' }}
                placeholder="Cari cabang, kota PTEN, kelurahan, kecamatan, sandi, role..."
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setPage(1);
                }}
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => { setSearchTerm(''); setPage(1); }}
                  style={{ position: 'absolute', right: '8px', background: 'none', border: 'none', cursor: 'pointer', color: '#878a99' }}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {/* Filter Wilayah */}
            <select
              className="filter-select"
              value={selectedWilayah}
              onChange={(e) => {
                setSelectedWilayah(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">Semua Wilayah ({wilayahList.length})</option>
              {wilayahList.map((w) => (
                <option key={w} value={w}>
                  {formatWilayahName(w)}
                </option>
              ))}
            </select>

            {/* Status Filter */}
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as any);
                setPage(1);
              }}
            >
              <option value="ALL">Semua Status</option>
              <option value="EXACT_MATCH">Exact Cocok Sempurna ({stats.exact})</option>
              <option value="HIGH_CONFIDENCE">High Confidence ({stats.highConf})</option>
              {stats.anomalies > 0 && <option value="ANOMALI">Perlu Review / Anomali ({stats.anomalies})</option>}
              {stats.placementReview > 0 && <option value="PENEMPATAN_REVIEW">Penempatan Belum Terverifikasi ({stats.placementReview})</option>}
              {stats.lintasWilayah > 0 && <option value="LINTAS_PROVINSI">Lintas Provinsi ({stats.lintasWilayah})</option>}
              <option value="F1_FALLBACK">Fase 1 · Blok fallback</option>
              <option value="F1_BEDA">Fase 1 · Kode pos berbeda</option>
              <option value="F1_TIDAK_ANALISA">Fase 1 · Kota tidak terpetakan</option>
            </select>
          </div>

          <div className="filter-group">
            <span style={{ fontSize: '0.78rem', color: '#878a99' }}>Tampilkan:</span>
            <select
              className="filter-select"
              value={pageSize}
              onChange={(e) => {
                const val = e.target.value === 'ALL' ? 'ALL' : Number(e.target.value);
                setPageSize(val);
                setPage(1);
              }}
            >
              <option value={15}>15 Baris</option>
              <option value={30}>30 Baris</option>
              <option value={50}>50 Baris</option>
              <option value={100}>100 Baris</option>
              <option value="ALL">Semua ({filteredRows.length})</option>
            </select>
          </div>
        </div>

        {/* ────────────────────────────────────────────────────────────────────────── */}
        {/* 4. DATA TABLES PER SUB-TAB                                                */}
        {/* ────────────────────────────────────────────────────────────────────────── */}
        {/* Inner tab seragam untuk semua fase: siap disetujui vs masih perlu kerja.
            Dulu dua tombol solid berisi emoji yang saling mendorong dan barisnya
            berpindah-pindah saat berganti tab. Sekarang strip segmented: ikon lucide,
            angka di dalam badge, dan tombol konteks di kanan sehingga tab diam di tempat. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div style={{ width: '100%', fontSize: '0.72rem', color: '#878a99', marginBottom: '-0.35rem' }}>
            Angka pada tab fase adalah baris yang menunggu persetujuan. Di dalam fase, <strong style={{ color: '#0ab39c' }}>Berhasil</strong> adalah baris otomatis yang siap disetujui; <strong style={{ color: '#d68b0c' }}>Perlu Validasi Manual</strong> hanya baris yang ditahan karena anomali atau bukti penempatan kurang.
          </div>
          <div
            role="tablist"
            aria-label="Pilih kelompok baris"
            style={{
              display: 'inline-flex', gap: '2px', alignItems: 'stretch',
              background: '#f3f6f9', border: '1px solid #e4e9ef', borderRadius: '8px', padding: '3px',
            }}
          >
            {([
              {
                key: 'BERES' as const,
                teks: stageTab === 1 ? 'Berhasil Dianalisa' : stageTab === 2 ? 'Outlet Tervalidasi' : stageTab === 3 ? 'Role Terpasang Rapi' : 'Siap Final',
                n: hitunganInner.beres,
                warna: '#0ab39c',
                Ikon: CheckCircle2,
              },
              {
                key: 'MANUAL' as const,
                teks: stageTab === 1 ? 'Perlu Analisa Manual' : stageTab === 2 ? 'Perlu Validasi Manual' : stageTab === 3 ? 'Perlu Review Role' : 'Ditandai Manual',
                n: hitunganInner.manual,
                warna: '#d68b0c',
                Ikon: AlertTriangle,
              },
            ]).map((t) => {
              const aktif = innerTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={aktif}
                  onClick={() => {
                    setInnerTab(t.key);
                    setPage(1);
                  }}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                    background: aktif ? t.warna : 'transparent',
                    color: aktif ? '#ffffff' : '#6c757d',
                    border: 'none', borderRadius: '6px',
                    padding: '0.35rem 0.75rem', fontSize: '0.78rem', fontWeight: 700,
                    cursor: 'pointer', whiteSpace: 'nowrap', transition: 'background 120ms, color 120ms',
                  }}
                >
                  <t.Ikon size={13} style={{ flexShrink: 0 }} />
                  <span>{t.teks}</span>
                  <span
                    style={{
                      minWidth: '2.4rem', textAlign: 'center', padding: '0.05rem 0.35rem', borderRadius: '999px',
                      background: aktif ? 'rgba(255,255,255,0.22)' : '#e6ebf1',
                      color: aktif ? '#ffffff' : '#6c757d',
                      fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', fontSize: '0.72rem', fontWeight: 700,
                    }}
                  >
                    {t.n.toLocaleString('id-ID')}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Aksi konteks di kanan — tab tidak bergeser saat MANUAL dipilih. */}
          {innerTab === 'MANUAL' && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={isProcessing || filteredRows.length === 0}
              onClick={() => {
                const ids = filteredRows.map((r) => r.id);
                onBersihkanManual(ids);
                setInnerTab('BERES');
                setPage(1);
                showToast(`${ids.length.toLocaleString('id-ID')} baris ditandai selesai — cek di tab sebelah kiri, lalu "Setujui Fase".`, 'info');
              }}
              style={{
                marginLeft: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                background: 'rgba(10, 179, 156, 0.12)',
                border: '1px solid rgba(10, 179, 156, 0.35)',
                color: '#0ab39c',
                fontWeight: 700,
                fontSize: '0.76rem',
                whiteSpace: 'nowrap',
              }}
              title="Semua baris yang tampil di tab ini dianggap sudah benar dan pindah ke tab Berhasil Dianalisa. Fase ini belum disetujui — masih bisa direvisi."
            >
              <Check size={13} />
              <span>Setujui semua ({filteredRows.length.toLocaleString('id-ID')})</span>
            </button>
          )}
        </div>

        {innerTab === 'MANUAL' && (
          <p style={{ margin: '0.4rem 0 0', fontSize: '0.74rem', color: '#878a99', lineHeight: 1.5 }}>
            {stageTab === 1 && 'Kotanya tidak ada di data PTEN — pilih kota PTEN lewat "Ganti Kab/Kota PTEN", atau setujui apa adanya.'}
            {stageTab === 2 && 'Cabang perlu diputuskan: beda kota/provinsi/pulau, koordinat mencurigakan, atau kota ini tidak ada di Data Cabang — pilih kandidat di kolom Rekomendasi.'}
            {stageTab === 3 && 'Skor kecocokan role rendah — ganti kandidat mapping, atau setujui apa adanya.'}
            {stageTab === 4 && 'Baris yang Anda tarik kembali dari Final Data. Setujui untuk mengirimnya lagi ke penyetujuan akhir.'}
          </p>
        )}

        {/* N3: bar aksi massal — hanya muncul saat ada baris terpilih di halaman ini */}
        {barisTerpilih.length > 0 && (
          <div
            style={{
              display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap',
              padding: '0.4rem 0.6rem', margin: '0 0 0.5rem', background: '#eef6ff',
              border: '1px solid #cfe3f7', borderRadius: '6px',
            }}
          >
            <strong style={{ fontSize: '0.78rem', color: '#405189' }}>{barisTerpilih.length.toLocaleString('id-ID')} baris terpilih</strong>
            <button type="button" className="btn btn-outline btn-sm" onClick={setujuiTerpilih} title="Setujui baris terpilih untuk fase yang sedang dibuka">
              <Check size={12} /> Setujui terpilih
            </button>
            {innerTab === 'BERES' && (
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setKonfirmasiRevisiMassal(true)} title="Kembalikan baris terpilih ke tab Perlu Analisa Manual">
                <RotateCcw size={12} /> Revisi terpilih
              </button>
            )}
            {innerTab === 'MANUAL' && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={gantiKotaTerpilih}
                title={kotaTerpilih.length > 1
                  ? `Pilihan mencakup ${kotaTerpilih.length} kota. Modal terbuka untuk kota pertama (${kapital(kotaTerpilih[0])}) — berlaku untuk seluruh kelurahan kota itu, bukan per baris.`
                  : 'Tetapkan kota/kabupaten PTEN untuk kota asal baris terpilih (berlaku untuk seluruh kelurahan kota itu)'}
              >
                <MapPin size={12} /> Ganti Kab/Kota PTEN{kotaTerpilih.length > 1 ? ` (${kotaTerpilih.length} kota)` : ''}
              </button>
            )}
            <button type="button" className="btn btn-outline btn-sm" onClick={() => simpanPilihan([])} title="Kosongkan pilihan">
              Batalkan pilihan
            </button>
          </div>
        )}
        <ConfirmDialog
          isOpen={konfirmasiRevisiMassal}
          icon={<RotateCcw size={18} />}
          accent="#d68b0c"
          title="Kembalikan baris terpilih ke manual?"
          message={`${barisTerpilih.length.toLocaleString('id-ID')} baris terpilih akan ditandai perlu diperiksa ulang dan keluar dari tab Berhasil Dianalisa.`}
          confirmLabel="Ya, Revisi terpilih"
          onConfirm={revisiTerpilih}
          onClose={() => setKonfirmasiRevisiMassal(false)}
        />

        <div ref={tableScrollRef} className="table-container" style={{ border: '1px solid #e9ebec', borderRadius: '6px', maxHeight: '600px', overflow: 'auto' }}>
          {/* N1: `max-content` + wadah scroll = tidak ada nilai yang dipotong jadi
              elipsis; sel tetap satu baris dan tabel digeser horizontal. */}
          <table className="modern-table" style={{ width: 'max-content', minWidth: '100%', fontSize: '0.78rem' }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 10, background: '#f3f6f9' }}>
              {/* TAB 1: ALL COLUMNS — urutan kolom permintaan operator:
                  identitas cabang (hasil Fase 2) → wilayah data → PTEN (hasil Fase 1) →
                  validasi per fase → aksi. */}
              {viewTab === 'all' && (
                <tr>
                  <th style={{ width: '34px', minWidth: '34px', textAlign: 'center', position: 'sticky', left: 0, background: '#f3f6f9', zIndex: 13, borderRight: '1px solid #e9ebec' }} title="Pilih semua baris pada halaman ini">
                    <input type="checkbox" checked={semuaHalamanTerpilih} onChange={gantiPilihanSemua} aria-label="Pilih semua baris pada halaman ini" style={{ cursor: 'pointer' }} />
                  </th>
                  {thSort('no', 'No', { width: '40px', textAlign: 'center', position: 'sticky', left: 34, background: '#f3f6f9', zIndex: 12, borderRight: '1px solid #e9ebec' })}
                  {thSort('wilayah', 'Wilayah', { width: '90px', textAlign: 'center' })}
                  {thSort('sandiCabang', 'Sandi Cabang', { width: '110px', textAlign: 'center' })}
                  {thSort('branchCode', 'Branch Code', { width: '95px', textAlign: 'center' })}
                  {thSort('kodeCabang', 'Kode Cabang', { width: '95px', textAlign: 'center' })}
                  {thSort('namaOutlet', 'Nama Outlet', { minWidth: '170px' })}
                  {thSort('statusOutlet', 'Status Outlet', { width: '95px', textAlign: 'center' })}
                  {thSort('alamat', 'ALAMAT', { minWidth: '200px' })}
                  {thSort('kodePosKelurahan', 'KODE POS', { width: '90px', textAlign: 'center' }, { title: 'Kode pos kelurahan ini pada Data KodePos' })}
                  {thSort('kelurahan', 'Kelurahan', { minWidth: '140px' })}
                  {thSort('kecamatan', 'Kecamatan', { minWidth: '140px' })}
                  {thSort('datiII', 'Dati II', { minWidth: '140px' }, { title: 'Sama seperti kolom KOTA PTEN (nama MAX 15 digit) — urutan ini mengikuti ekspor Excel. Berubah oranye bila kota menurut Data KodePos berbeda.' })}
                  {thSort('provinsi', 'Provinsi', { minWidth: '130px' })}
                  {thSort('kotaPtenMax15', 'KOTA PTEN', { minWidth: '140px', borderLeft: '2px solid #b7ebe4' })}
                  {thSort('kodePosPten', 'KODE POS PTEN', { width: '115px', textAlign: 'center' })}
                  {thSort('statusPten', 'Validasi Fase 1', { width: '165px', textAlign: 'center', background: '#eef7ff', color: '#3577f1' }, { title: 'Hasil analisa Fase 1 (PTEN & Kode Pos) untuk baris ini' })}
                  {thSort('validasi2', 'Validasi Fase 2', { width: '175px', textAlign: 'center', background: '#fff9f0', color: '#d68b0c' }, { title: 'Hasil analisa Fase 2 (Wilayah & Master Cabang) untuk baris ini' })}
                  {thSort('validasi3', 'Validasi Fase 3', { width: '175px', textAlign: 'center', background: '#f0fdf8', color: '#0ab39c' }, { title: 'Hasil analisa Fase 3 (Mapping Role & Wondr) untuk baris ini' })}
                  <th style={{ width: '95px', textAlign: 'center' }}>Aksi Review</th>
                </tr>
              )}

              {/* TAB 2: FASE 1 PTEN & KODE POS (grup header: Data Pos vs Data PTEN) */}
              {viewTab === 'fase1' && (
                <>
                  <tr>
                    <th style={{ width: '34px', textAlign: 'center', verticalAlign: 'middle' }} rowSpan={2} title="Pilih semua baris pada halaman ini">
                      <input type="checkbox" checked={semuaHalamanTerpilih} onChange={gantiPilihanSemua} aria-label="Pilih semua baris pada halaman ini" style={{ cursor: 'pointer' }} />
                    </th>
                    {thSort('no', 'No', { width: '40px', textAlign: 'center', verticalAlign: 'middle' }, { rowSpan: 2 })}
                    <th colSpan={5} style={{ textAlign: 'center', background: '#eff6fb', color: '#299cdb', borderLeft: '2px solid #e3eff7' }}>
                      📮 DATA POS (Kelurahan &amp; Wilayah Administrasi)
                    </th>
                    <th colSpan={3} style={{ textAlign: 'center', background: '#eefaf6', color: '#0ab39c', borderLeft: '2px solid #b7ebe4' }}>
                      {innerTab === 'MANUAL'
                        ? '🛡️ DATA PTEN (belum terpetakan)'
                        : '🛡️ DATA PTEN (Kota / Provinsi / Kode Pos)'}
                    </th>
                    <th rowSpan={2} style={{ width: '110px', textAlign: 'center', verticalAlign: 'middle' }}>Aksi Review</th>
                  </tr>
                  <tr>
                    {thSort('kelurahan', 'Kelurahan', { minWidth: '140px', borderLeft: '2px solid #e3eff7' })}
                    {thSort('kotaKodePos', 'Kota/Kab (dari KodePos)', { minWidth: '150px' }, { title: 'Nama kota/kabupaten persis seperti tertulis di Data KodePos — hanya pembanding tampilan, tidak ikut disimpan di baris hasil' })}
                    {thSort('kecamatan', 'Kecamatan', { minWidth: '140px' })}
                    {thSort('provinsi', 'Provinsi', { minWidth: '130px' })}
                    {thSort('kodePosKelurahan', 'Kode Pos', { width: '90px', textAlign: 'center' })}
                    {thSort('kotaPten', 'Kota / Kabupaten', { minWidth: '150px', borderLeft: '2px solid #b7ebe4' })}
                    {thSort('kodePosPten', 'Kode Pos PTEN', { width: '115px', textAlign: 'center' })}
                    {thSort('statusPten', 'Status PTEN', { minWidth: '170px', textAlign: 'center' })}
                  </tr>
                </>
              )}

              {/* TAB 3: FASE 2 WILAYAH & CABANG (kandidat kiri sticky, gaya tab "Rekomendasi Data" lama) */}
              {viewTab === 'fase2' && (
                <tr>
                  {/* Kolom pilihan ikut sticky: tabel Fase 2 lebar dan wajib di-scroll
                      horizontal, jadi checkbox harus tetap terlihat saat memilih. */}
                  <th style={{ width: '34px', minWidth: '34px', textAlign: 'center', position: 'sticky', left: 0, background: '#f3f6f9', zIndex: 13, borderRight: '1px solid #e9ebec' }} title="Pilih semua baris pada halaman ini">
                    <input type="checkbox" checked={semuaHalamanTerpilih} onChange={gantiPilihanSemua} aria-label="Pilih semua baris pada halaman ini" style={{ cursor: 'pointer' }} />
                  </th>
                  {thSort('no', 'No', { width: '40px', textAlign: 'center', position: 'sticky', left: 34, background: '#f3f6f9', zIndex: 12, borderRight: '1px solid #e9ebec' })}
                  <th
                    style={{
                      width: '420px',
                      minWidth: '420px',
                      maxWidth: '420px',
                      textAlign: 'left',
                      background: '#fff9f0',
                      color: '#d68b0c',
                      position: 'sticky',
                      left: '74px',
                      zIndex: 12,
                      boxShadow: '3px 0 6px -2px rgba(0,0,0,0.06)',
                      borderRight: '2px solid #f7b84b',
                    }}
                  >
                    Kandidat Rekomendasi Master
                  </th>
                  {thSort('wilayah', 'Kanwil', { width: '85px', textAlign: 'center' })}
                  {thSort('sandiCabang', 'Sandi Cabang', { width: '90px', textAlign: 'center' })}
                  {thSort('branchCode', 'Branch Code', { width: '95px', textAlign: 'center' })}
                  {thSort('kodeCabang', 'Kode Cabang', { width: '85px', textAlign: 'center' })}
                  {/* Nama Outlet & Alamat Cabang sengaja TIDAK ditampilkan di sini: keduanya
                      milik cabang hasil rekomendasi, bukan data baris ini. Yang dibutuhkan
                      operator untuk memutuskan adalah identitas wilayah barisnya. */}
                  {thSort('kelurahan', 'Kelurahan', { minWidth: '140px' })}
                  {thSort('kecamatan', 'Kecamatan', { minWidth: '140px' })}
                  {thSort('kotaPtenMax15', 'Kota / Kab (MAX 15 Digit)', { minWidth: '150px' }, { title: 'Wajib dari kolom PTEN "KOTA/KABUPATEN MAX 15 DIGIT"' })}
                  {thSort('kodePosPten', 'Kode Pos', { width: '95px', textAlign: 'center' }, { title: 'Kode pos dari data PTEN (hasil tabrakan Fase 1)' })}
                  <th style={{ width: '95px', textAlign: 'center' }}>Aksi Review</th>
                </tr>
              )}

              {/* TAB 4: FASE 3 MAPPING ROLE & WONDR
                  Kolom sesuai permintaan operator: role dulu (keputusan yang diambil di tab ini),
                  lalu identitas cabang hasil Fase 2 yang jadi acuannya, lalu data wilayah baris. */}
              {viewTab === 'fase3' && (
                <tr>
                  <th style={{ width: '34px', minWidth: '34px', textAlign: 'center', position: 'sticky', left: 0, background: '#f3f6f9', zIndex: 13, borderRight: '1px solid #e9ebec' }} title="Pilih semua baris pada halaman ini">
                    <input type="checkbox" checked={semuaHalamanTerpilih} onChange={gantiPilihanSemua} aria-label="Pilih semua baris pada halaman ini" style={{ cursor: 'pointer' }} />
                  </th>
                  {thSort('validasi3', 'Rekomendasi Mapping Role', {
                    width: '420px',
                    minWidth: '420px',
                    maxWidth: '420px',
                    textAlign: 'left',
                    background: '#f0fdf8',
                    color: '#0ab39c',
                    position: 'sticky',
                    left: '34px',
                    zIndex: 12,
                    boxShadow: '3px 0 6px -2px rgba(0,0,0,0.06)',
                    borderRight: '2px solid rgba(10,179,156, 0.35)',
                  }, { title: 'Hasil analisa Fase 3 untuk baris ini' })}
                  <th style={{ width: '400px', minWidth: '400px', maxWidth: '400px', textAlign: 'left', background: '#fff9f0', color: '#d68b0c', borderRight: '2px solid #f7b84b' }} title="Cabang Master yang terpilih di Fase 2 — acuan rekomendasi role di kolom kiri">
                    Data Master Outlet
                  </th>
                  {thSort('kodePosPten', 'Kode Pos', { width: '95px', textAlign: 'center' }, { title: 'Kode pos dari data PTEN (hasil tabrakan Fase 1)' })}
                  {thSort('kelurahan', 'Kelurahan', { minWidth: '140px' })}
                  {thSort('kecamatan', 'Kecamatan', { minWidth: '140px' })}
                  {thSort('kotaPtenMax15', 'Kota / Kab (MAX 15 Digit)', { minWidth: '150px' }, { title: 'Wajib dari kolom PTEN "KOTA/KABUPATEN MAX 15 DIGIT"' })}
                  {thSort('provinsi', 'Provinsi', { minWidth: '130px' })}
                  <th style={{ width: '110px', textAlign: 'center', verticalAlign: 'middle' }}>Aksi Review</th>
                </tr>
              )}
            </thead>
            <tbody>
              {activeSubTab === 'fase2' && !fase2SudahJalan ? (
                <tr>
                  <td colSpan={25} style={{ textAlign: 'center', padding: '2.5rem', color: '#878a99' }}>
                    {isProcessing
                      ? 'Fase 2 sedang dianalisa — daftar kandidat ditampilkan setelah selesai.'
                      : 'Fase 2 belum dijalankan. Jalankan fase ini pada kartu fase di atas; daftar kandidat sengaja belum ditampilkan supaya tab tetap ringan.'}
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={25} style={{ textAlign: 'center', padding: '2.5rem', color: '#878a99' }}>
                    {fs.jumlahAktif > 0
                      ? `Tidak ada baris yang cocok dengan ${fs.jumlahAktif} saringan kolom di kepala tabel${searchTerm ? ` dan pencarian "${searchTerm}"` : ''}.`
                      : `Tidak ada baris analisa yang cocok dengan filter pencarian "${searchTerm}".`}
                  </td>
                </tr>
              ) : (
                <>
                  {win.active && win.padTop > 0 && <tr aria-hidden="true" style={{ height: `${win.padTop}px` }} />}
                  {renderedRows.map((r, i) => {
                    const idx = rowOffset + i;
                    const displayIdx = pageSize === 'ALL' ? idx + 1 : (page - 1) * (pageSize as number) + idx + 1;
                    const p2 = f2Aktif.get(r.id);

                    // Master kandidat aktif — dipakai Fase 3 bila Branch Code baris belum
                    // tertulis. Kolom Fase 2 membaca dari `f2Aktif` (satu sumber di atas).
                    const _f2Entry = fase2Recs.get(r.id);
                    const _f2Cands = _f2Entry?.rec?.candidates || [];
                    const _f2Audit = _f2Entry?.rec?.userPrefilledAudit;
                    const _f2ActiveRank = fase2Choice[r.id] || (_f2Audit?.matchedRank && _f2Audit.matchedRank <= 3 ? _f2Audit.matchedRank : 1);
                    const _activeCandMaster = (_f2Cands.find((c) => c.rank === _f2ActiveRank) || _f2Cands[0])?.master ?? null;

                    return (
                    <tr
                      key={r.id || idx}
                      data-vrow={i === 0 ? 'true' : undefined}
                      style={{ background: idx % 2 === 0 ? '#ffffff' : '#f9fbfd' }}
                    >
                      <td
                        style={{
                          width: '34px',
                          minWidth: '34px',
                          textAlign: 'center',
                          ...(viewTab === 'all' || viewTab === 'fase2' || viewTab === 'fase3'
                            ? { position: 'sticky', left: 0, zIndex: 6, background: idx % 2 === 0 ? '#ffffff' : '#f9fbfd', borderRight: '1px solid #e9ebec' }
                            : {}),
                        }}
                      >
                        <input type="checkbox" checked={terpilih.has(r.id)} onChange={() => toggleTerpilih(r.id)} aria-label={`Pilih baris ${r.no}`} style={{ cursor: 'pointer' }} />
                      </td>
                      {/* TAB 1: ALL COLUMNS — Data Final */}
                      {viewTab === 'all' && (
                        <>
                          <td style={{ textAlign: 'center', color: '#878a99', position: 'sticky', left: 34, zIndex: 5, background: idx % 2 === 0 ? '#ffffff' : '#f9fbfd', borderRight: '1px solid #e9ebec' }}>{displayIdx}</td>
                          <td style={{ textAlign: 'center' }}>
                            <span className="badge badge-level1">{r.wilayah || p2?.wilayah || '-'}</span>
                          </td>
                          <td className="code-cell" style={{ textAlign: 'center' }}>{r.sandiCabang || p2?.sandiCabang || '-'}</td>
                          <td className="code-cell" style={{ textAlign: 'center' }}>{r.branchCode || p2?.branchCode || '-'}</td>
                          <td className="code-cell" style={{ textAlign: 'center' }}>{r.kodeCabang || p2?.kodeCabang || '-'}</td>
                          <td style={{ fontWeight: 600, color: '#405189' }}>{r.namaOutlet || p2?.namaOutlet || '-'}</td>
                          <td style={{ textAlign: 'center' }}>{r.statusOutlet || p2?.statusOutlet || '-'}</td>
                          <td title={r.alamat || p2?.alamat || ''}>{r.alamat || p2?.alamat || '-'}</td>
                          <td className="code-cell" style={{ textAlign: 'center', color: '#0ab39c', fontWeight: 700 }}>{r.kodePosKelurahan || r.kodePosPten || '-'}</td>
                          <td style={{ fontWeight: 700 }}>{kapital(r.kelurahan)}</td>
                          <td>{kapital(r.kecamatan)}</td>
                          <td style={{ color: kotaKodePosDari(r) && kotaKodePosDari(r) !== (r.kotaPtenMax15 || r.kotaPten) ? '#d68b0c' : '#495057' }} title={`Nilai sama dengan kolom KOTA PTEN (aturan ekspor). Menurut Data KodePos kota ini: ${kapital(kotaKodePosDari(r)) || 'tidak ada'}`}>
                            {kapital(r.kotaPtenMax15 || r.kotaPten) || '—'}
                          </td>
                          <td>{kapital(r.provinsi)}</td>
                          <td style={{ fontWeight: 700, borderLeft: '2px solid #b7ebe4' }} title={`Nama persis di PTEN: ${kapital(r.kotaPten) || '-'}`}>{kapital(r.kotaPtenMax15 || r.kotaPten) || '—'}</td>
                          <td className="code-cell" style={{ textAlign: 'center', color: '#0ab39c', fontWeight: 700 }}>
                            {/* Baris kelurahan yang belum terpetakan warisi kode pos kelurahan,
                                bukan dari PTEN. Baris blok PTEN yatim justru MEMANG membawa kode
                                pos PTEN-nya — itu identitasnya, jangan disembunyikan. */}
                            {r.kategori === 'TIDAK_ANALISA' && !r.blokPtenYatim ? '—' : r.kodePosPten || '—'}
                          </td>
                          <SelValidasi p={penjelasanFase1(r)} warnaGaris="2px solid #d8ecff" />
                          <SelValidasi p={penjelasanFase2(r)} warnaGaris="2px solid #f7e3bf" />
                          <SelValidasi p={penjelasanFase3(r)} warnaGaris="2px solid #c7ecdc" />
                        </>
                      )}

                      {/* TAB 2: FASE 1 PTEN & KODE POS — Data Pos | Data PTEN */}
                      {viewTab === 'fase1' && (
                        <>
                          <td style={{ textAlign: 'center', color: '#878a99' }}>{r.kelurahanSeq ?? displayIdx}</td>
                          <td style={{ fontWeight: 700, color: '#212529', borderLeft: '2px solid #e3eff7' }}>{kapital(r.kelurahan)}</td>
                          <td style={{ color: kotaKodePosDari(r) && kotaKodePosDari(r) !== r.kotaPten ? '#d68b0c' : '#495057' }} title="Dari Data KodePos (tampilan saja)">{kapital(kotaKodePosDari(r)) || '—'}</td>
                          <td>{kapital(r.kecamatan)}</td>
                          <td>{kapital(r.provinsi)}</td>
                          <td className="code-cell" style={{ textAlign: 'center', color: '#299cdb', fontWeight: 700 }}>
                            {r.kodePosKelurahan || '—'}
                          </td>
                          <td style={{ fontWeight: 700, color: r.kotaPten ? '#212529' : '#f0ad4e', borderLeft: '2px solid #b7ebe4' }}>
                            {kapital(r.kotaPten) || `${kapital(r.groupKota)} (belum terpetakan ke PTEN)`}
                          </td>
                          <td className="code-cell" style={{ textAlign: 'center', color: '#0ab39c', fontWeight: 700 }}>
                            {/* Kelurahan yang belum terpetakan warisi kode posnya sendiri, bukan
                                dari PTEN. Blok PTEN yatim justru membawa kode PTEN aslinya. */}
                            {r.kategori === 'TIDAK_ANALISA' && !r.blokPtenYatim ? '—' : r.kodePosPten || '—'}
                          </td>
                          {/* Satu kartu label: warna = status, teks kecil di bawahnya = alasannya */}
                          <td style={{ textAlign: 'center' }} title={r.placementMethod || ''}>
                            {(() => {
                              const p = penjelasanFase1(r);
                              const cls = p.nada === 'ok' ? 'badge-match' : p.nada === 'waspada' ? 'badge-level2' : 'badge-diff';
                              const usulan = r.kandidatBlokPten || [];
                              const jejak = r.masterPunyaKode;
                              const dipatok = blokOverrides[String(r.kodePosKelurahan || '').trim()];
                              return (
                                <>
                                  <span className={`badge ${cls}`}>{p.label}</span>
                                  <div
                                    title={p.alasan}
                                    style={{
                                      fontSize: '0.62rem',
                                      color: '#878a99',
                                      margin: '2px auto 0',
                                      maxWidth: '190px',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                    }}
                                  >
                                    {p.alasan}
                                  </div>
                                  {/* Blok yatim TAPI master punya kelurahan berkode sama:
                                      baris itu tidak ikut diproses run ini, bukan kalah tabrak. */}
                                  {r.blokPtenYatim && jejak && jejak.jumlah > 0 && (
                                    <div className="ar-usulan">
                                      <span
                                        className="ar-usulan-teks ar-usulan-teks--waspada"
                                        title={`Master Kode Pos memuat ${jejak.jumlah} kelurahan berkode ${r.kodePosPten} (kota: ${jejak.kota}), tapi tidak satu pun ikut diproses pada run ini — cek sumber Master Kode Pos yang dipakai, atau peta kotanya ke PTEN lain.`}
                                      >
                                        master punya {jejak.jumlah} kelurahan {r.kodePosPten} — tak ikut diproses
                                      </span>
                                    </div>
                                  )}
                                  {/* Blok yatim: usulan kelurahan + tombolnya. Mesin tidak
                      pernah mempatok sendiri — ini keputusan operator. */}
                                  {usulan.length > 0 && onSetujuiBlok && (
                                    <div className="ar-usulan">
                                      <span className="ar-usulan-teks" title={usulan.map((u) => `${u.kodePos} ${u.kelurahan} / ${u.kecamatan}`).join(' · ')}>
                                        usulan {usulan[0].kodePos} {kapital(usulan[0].kelurahan)}
                                      </span>
                                      <button
                                        type="button"
                                        className="ar-usulan-btn"
                                        disabled={isProcessing || !r.kodePosPten}
                                        onClick={() => onSetujuiBlok(String(r.kodePosPten), usulan[0].kodePos)}
                                        title={`Patok blok ${r.kodePosPten} ke kelurahan berkode ${usulan[0].kodePos} (${usulan[0].kelurahan}) lalu jalankan ulang analisa`}
                                      >
                                        <Check size={11} />
                                        <span>Setujui</span>
                                      </button>
                                    </div>
                                  )}
                                  {dipatok && onBatalkanPatokBlok && (
                                    <div className="ar-usulan">
                                      <span className="ar-usulan-teks">dipatok operator → blok {dipatok}</span>
                                      <button
                                        type="button"
                                        className="ar-usulan-batal"
                                        disabled={isProcessing}
                                        onClick={() => onBatalkanPatokBlok(String(r.kodePosKelurahan))}
                                        title="Batalkan patokan — blok kembali ke antrean review"
                                      >
                                        <span>Batalkan</span>
                                      </button>
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                          </td>
                        </>
                      )}

                      {/* TAB 3: FASE 2 WILAYAH & CABANG */}
                      {viewTab === 'fase2' && (
                        <>
                          <td style={{ textAlign: 'center', color: '#878a99', position: 'sticky', left: 34, background: '#fff', zIndex: 5, borderRight: '1px solid #e9ebec' }}>{displayIdx}</td>
                          {(() => {
                            const entry = fase2Recs.get(r.id);
                            const cands = entry?.rec?.candidates || [];
                            const tdStyle: React.CSSProperties = {
                              position: 'sticky',
                              left: '74px',
                              zIndex: 5,
                              width: '420px',
                              minWidth: '420px',
                              maxWidth: '420px',
                              background: r.fase2Approved ? '#e8f7f5' : '#fffdfa',
                              padding: '0.45rem 0.55rem',
                              verticalAlign: 'top',
                              boxShadow: '3px 0 6px -2px rgba(0,0,0,0.06)',
                              borderRight: '2px solid rgba(247,184,75,0.45)',
                            };
                            if (!entry || !cands.length)
                              return (
                                <td style={tdStyle}>
                                  <span style={{ fontSize: '0.72rem', color: '#adb5bd' }}>Tidak ada kandidat (Master Cabang kosong)</span>
                                </td>
                              );
                            const rec = entry.rec!;
                            const audit = rec.userPrefilledAudit;
                            const activeRank = fase2Choice[r.id] || (audit && audit.matchedRank && audit.matchedRank <= 3 ? audit.matchedRank : 1);
                            const activeCand = cands.find((c) => c.rank === activeRank) || cands[0];
                            const m = activeCand.master;
                            const isTop1 = activeCand.rank === 1;
                            const badgeBg = isTop1 ? 'rgba(10,179,156,0.12)' : activeCand.rank === 2 ? 'rgba(247,184,75,0.15)' : 'rgba(53,119,241,0.1)';
                            const badgeColor = isTop1 ? '#0ab39c' : activeCand.rank === 2 ? '#d68b0c' : '#3577f1';
                            const candWilayah = extractWilayahFromBranchCode(String(m['Branch Code'] || m['Kode Cabang'] || '').trim(), wilayahSettings, r.wilayah);
                            const isKelMatched = !!(r.kelurahan && m.Kelurahan && cleanKelurahan(r.kelurahan) === cleanKelurahan(m.Kelurahan));
                            const isKecMatched = !!(r.kecamatan && m.Kecamatan && cleanKecamatan(r.kecamatan) === cleanKecamatan(m.Kecamatan));
                            return (
                              <td style={tdStyle}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                                  {(r.fase2Temuan?.length || 0) > 0 && (
                                    <div
                                      title={r.fase2Temuan.join(' · ')}
                                      style={{
                                        padding: '0.2rem 0.45rem',
                                        borderRadius: '4px',
                                        fontSize: '0.68rem',
                                        fontWeight: 600,
                                        background: 'rgba(240,101,72,0.1)',
                                        color: '#c0392b',
                                        border: '1px solid rgba(240,101,72,0.3)',
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                      }}
                                    >
                                      Perlu diputuskan: {r.fase2Temuan.join(' · ')}
                                    </div>
                                  )}
                                  {audit && audit.hasPrefilled && (
                                    <div
                                      title={`Di data terisi: "${audit.prefilledText}". ${audit.message}`}
                                      style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '0.35rem',
                                        padding: '0.2rem 0.45rem',
                                        borderRadius: '4px',
                                        fontSize: '0.68rem',
                                        fontWeight: 600,
                                        background:
                                          audit.status === 'match_top1' ? 'rgba(10,179,156,0.08)'
                                          : audit.status === 'match_top2' || audit.status === 'match_top3' ? 'rgba(247,184,75,0.12)'
                                          : 'rgba(53,119,241,0.08)',
                                        color:
                                          audit.status === 'match_top1' ? '#07796a'
                                          : audit.status === 'match_top2' || audit.status === 'match_top3' ? '#925807'
                                          : '#3577f1',
                                        border: `1px solid ${
                                          audit.status === 'match_top1' ? 'rgba(10,179,156,0.28)'
                                          : audit.status === 'match_top2' || audit.status === 'match_top3' ? 'rgba(247,184,75,0.35)'
                                          : 'rgba(53,119,241,0.25)'}`,
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                      }}
                                    >
                                      {audit.status === 'match_top1' ? (
                                        <CheckCircle2 size={12} color="#0ab39c" style={{ flexShrink: 0 }} />
                                      ) : audit.status === 'match_top2' || audit.status === 'match_top3' ? (
                                        <AlertTriangle size={12} color="#d68b0c" style={{ flexShrink: 0 }} />
                                      ) : (
                                        <Info size={12} color="#3577f1" style={{ flexShrink: 0 }} />
                                      )}
                                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        Di data: <strong>"{audit.prefilledText}"</strong> → {audit.message}
                                      </span>
                                    </div>
                                  )}
                                  {cands.length > 1 && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: '0.1rem' }}>
                                      <span style={{ fontSize: '0.68rem', color: '#878a99', fontWeight: 600, flexShrink: 0, whiteSpace: 'nowrap' }}>Opsi:</span>
                                      {cands.map((cand) => {
                                        const isSelected = cand.rank === activeCand.rank;
                                        const pillBg = cand.rank === 1 ? '#0ab39c' : cand.rank === 2 ? '#d68b0c' : '#3577f1';
                                        const isUserChoice = audit?.matchedRank === cand.rank;
                                        return (
                                          <button
                                            key={`pill-${r.id}-${cand.rank}`}
                                            type="button"
                                            onClick={() => {
                                              setFase2Choice((prev) => ({ ...prev, [r.id]: cand.rank }));
                                              applyFase2Candidate(r, cand.master);
                                            }}
                                            title={`Klik untuk melihat Pilihan ${cand.rank} (${cand.score}%)${cand.diLuarZona ? ' - cabang ini di LUAR kota/provinsi data ini, ditambah hanya supaya Anda punya tiga pilihan' : ''}${isUserChoice ? ' - Ini cabang yang terisi di data' : ''}`}
                                            style={{
                                              display: 'inline-flex',
                                              alignItems: 'center',
                                              gap: '0.25rem',
                                              padding: '0.15rem 0.45rem',
                                              borderRadius: '9999px',
                                              fontSize: '0.7rem',
                                              fontWeight: isSelected ? 700 : 500,
                                              background: isSelected ? pillBg : '#f3f6f9',
                                              color: isSelected ? '#ffffff' : '#495057',
                                              border: isSelected ? `1px solid ${pillBg}` : isUserChoice ? '1px dashed #d68b0c' : '1px solid #e9ebec',
                                              cursor: 'pointer',
                                              flexShrink: 0,
                                              whiteSpace: 'nowrap',
                                            }}
                                          >
                                            <span>{cand.rank === 1 ? 'Pilihan 1' : `Pilihan ${cand.rank}`}</span>
                                            {isUserChoice && (
                                              <span style={{ fontSize: '0.58rem', padding: '0.02rem 0.25rem', borderRadius: '3px', background: isSelected ? 'rgba(255,255,255,0.3)' : 'rgba(214,139,12,0.15)', color: isSelected ? '#ffffff' : '#925807', fontWeight: 700 }}>
                                                Pilihan Anda
                                              </span>
                                            )}
                                            <span style={{ fontSize: '0.65rem', padding: '0.05rem 0.3rem', borderRadius: '9999px', background: isSelected ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.06)', color: isSelected ? '#ffffff' : '#6c757d', fontWeight: 700 }}>
                                              {cand.score}%
                                            </span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                  <div
                                    style={{
                                      border: isTop1 ? '1px solid rgba(10,179,156,0.35)' : '1px solid #e9ebec',
                                      borderRadius: '6px',
                                      padding: '0.45rem 0.6rem',
                                      background: isTop1 ? '#ffffff' : '#fafafa',
                                      boxShadow: isTop1 ? '0 1px 2px rgba(10,179,156,0.08)' : 'none',
                                      overflow: 'hidden',
                                    }}
                                  >
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.35rem', marginBottom: '0.3rem', flexWrap: 'nowrap' }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', flexShrink: 0, whiteSpace: 'nowrap' }}>
                                        <span style={{ padding: '0.1rem 0.38rem', borderRadius: '3px', fontSize: '0.67rem', fontWeight: 700, background: badgeBg, color: badgeColor }}>
                                          {isTop1 ? 'Pilihan 1 (Utama)' : `Pilihan ${activeCand.rank} (Alternatif)`}
                                        </span>
                                        {activeCand.diLuarZona && (
                                          <span style={{ padding: '0.1rem 0.38rem', borderRadius: '3px', fontSize: '0.67rem', fontWeight: 700, background: 'rgba(214,139,12,0.12)', color: '#925807' }} title="Kota ini punya kurang dari tiga cabang di Master, jadi pilihan ini diambil dari luar kota/provinsi — bukan hasil pencocokan otomatis">
                                            LUAR ZONA
                                          </span>
                                        )}
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.15rem', fontSize: '0.67rem', fontWeight: 600, color: badgeColor }}>
                                          <Sparkles size={10} /> Skor {activeCand.score}%
                                        </span>
                                        {activeCand.formattedDistance && (
                                          <span
                                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.15rem', fontSize: '0.67rem', fontWeight: 600, color: '#0d9488', background: 'rgba(13,148,136,0.08)', padding: '0.08rem 0.32rem', borderRadius: '3px' }}
                                            title={`Estimasi jarak fisik: ${activeCand.formattedDistance} (${activeCand.distanceBasis || 'Jarak darat'})`}
                                          >
                                            <MapPin size={9} /> {activeCand.formattedDistance}
                                          </span>
                                        )}
                                      </div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', flexShrink: 0 }}>
                                        {activeCand.googleMapsUrl && (
                                          <a
                                            href={activeCand.googleMapsUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            title="Buka rute navigasi & cek jarak real di Google Maps"
                                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.2rem', height: '18px', padding: '0 0.35rem', fontSize: '0.67rem', fontWeight: 600, color: '#3577f1', background: 'rgba(53,119,241,0.08)', border: '1px solid rgba(53,119,241,0.25)', borderRadius: '3px', textDecoration: 'none' }}
                                          >
                                            <ExternalLink size={10} /> Maps
                                          </a>
                                        )}
                                        <button
                                          type="button"
                                          title="Lihat alasan penilaian skor & detail wilayah"
                                          onClick={() => setFase2Detail({ row: r, target: entry.target, rec, chosen: activeCand })}
                                          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '18px', height: '18px', borderRadius: '3px', border: '1px solid #ced4da', background: '#f9fbfd', color: '#878a99', cursor: 'pointer', padding: 0 }}
                                        >
                                          <Info size={10} />
                                        </button>
                                      </div>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', marginBottom: '0.1rem' }}>
                                      <div style={{ fontSize: '0.81rem', fontWeight: 600, color: '#212529', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${m['Sandi Cabang'] || m.Cabang || m.Sandi || '-'}${m['Nama Outlet'] ? ` • ${m['Nama Outlet']}` : ''}${m.ALAMAT ? ` — ${m.ALAMAT}` : ''}`}>
                                        {m['Sandi Cabang'] || m.Cabang || m.Sandi || '-'}
                                        {m['Nama Outlet'] && (
                                          <span style={{ fontSize: '0.73rem', color: '#405189', fontWeight: 500, marginLeft: '0.35rem' }}>• {m['Nama Outlet']}</span>
                                        )}
                                      </div>
                                      <button
                                        type="button"
                                        className="btn btn-outline btn-sm"
                                        onClick={() => applyFase2Candidate(r, m)}
                                        disabled={isProcessing}
                                        title="Pilih dan setujui cabang master ini"
                                        style={{
                                          fontSize: '0.69rem',
                                          padding: '0.16rem 0.52rem',
                                          color: badgeColor,
                                          borderColor: isTop1 ? 'rgba(10,179,156,0.45)' : activeCand.rank === 2 ? 'rgba(214,139,12,0.45)' : 'rgba(53,119,241,0.45)',
                                          background: isTop1 ? 'rgba(10,179,156,0.08)' : activeCand.rank === 2 ? 'rgba(214,139,12,0.08)' : 'rgba(53,119,241,0.08)',
                                          fontWeight: 600,
                                          whiteSpace: 'nowrap',
                                          flexShrink: 0,
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: '0.2rem',
                                        }}
                                      >
                                        <Check size={11} /> Gunakan Cabang Ini
                                      </button>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', margin: '0.12rem 0 0.22rem' }}>
                                      <span className="code-cell" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.69rem', background: '#f3f6f9', color: '#405189', padding: '0.08rem 0.4rem', borderRadius: '3px', border: '1px solid #e9ebec', fontWeight: 600 }} title={`Kode Branch: ${candWilayah.branchCode || '-'}`}>
                                        <Building2 size={10} /> Branch: <strong>{candWilayah.branchCode || '-'}</strong>
                                      </span>
                                      <span className="badge badge-match" style={{ fontSize: '0.69rem', padding: '0.08rem 0.45rem', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }} title={`Wilayah hasil setting: ${candWilayah.wilayahName}`}>
                                        <MapPin size={9} /> {candWilayah.wilayahName}
                                      </span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.69rem', color: '#495057', background: '#f9fbfd', padding: '0.18rem 0.45rem', borderRadius: '4px', border: '1px solid #e9ebec', flexWrap: 'wrap' }}>
                                      <span>Kel: <strong style={{ color: isKelMatched ? '#0ab39c' : '#212529' }}>{kapital(m.Kelurahan) || '-'}</strong></span>
                                      {isKelMatched && <span style={{ fontSize: '0.6rem', padding: '0.02rem 0.25rem', borderRadius: '3px', background: 'rgba(10,179,156,0.12)', color: '#0ab39c', fontWeight: 700 }} title="Kelurahan sama persis">✓ Kelurahan Sama</span>}
                                      <span style={{ color: '#ced4da' }}>•</span>
                                      <span>Kec: <strong style={{ color: isKecMatched ? '#3577f1' : '#212529' }}>{kapital(m.Kecamatan) || '-'}</strong></span>
                                      {isKecMatched && <span style={{ fontSize: '0.6rem', padding: '0.02rem 0.25rem', borderRadius: '3px', background: 'rgba(53,119,241,0.1)', color: '#3577f1', fontWeight: 700 }} title="Kecamatan sama persis">✓ Kecamatan Sama</span>}
                                      <span style={{ color: '#ced4da' }}>•</span>
                                      <span>{kapital(m['Dati II']) || '-'}</span>
                                    </div>
                                    <div style={{ fontSize: '0.68rem', color: '#6c757d', marginTop: '0.25rem' }}>{activeCand.reason}</div>
                                  </div>
                                </div>
                              </td>
                            );
                          })()}
                          <td style={{ textAlign: 'center' }}>
                            <span className="badge badge-level1">{r.wilayah || p2?.wilayah || '-'}</span>
                          </td>
                          <td className="code-cell" style={{ textAlign: 'center' }}>{r.sandiCabang || p2?.sandiCabang || '-'}</td>
                          <td className="code-cell" style={{ textAlign: 'center' }}>{r.branchCode || p2?.branchCode || '-'}</td>
                          <td className="code-cell" style={{ textAlign: 'center' }}>{r.kodeCabang || p2?.kodeCabang || '-'}</td>
                          <td style={{ fontWeight: 700 }}>{kapital(r.kelurahan)}</td>
                          <td>{kapital(r.kecamatan)}</td>
                          <td style={{ fontWeight: 600 }} title="Kolom PTEN KOTA/KABUPATEN MAX 15 DIGIT">{kapital(r.kotaPtenMax15 || r.kotaPten)}</td>
                          <td className="code-cell" style={{ textAlign: 'center', fontWeight: 700 }} title={r.kodePosKelurahan && r.kodePosKelurahan !== r.kodePosPten ? `Kode pos kelurahan ini sendiri: ${r.kodePosKelurahan}` : undefined}>{r.kodePosPten || r.kodePosKelurahan || '-'}</td>
                        </>
                      )}

                      {/* TAB 4: FASE 3 MAPPING ROLE & WONDR */}
                      {viewTab === 'fase3' && (
                        <>
                          {/* Kolom 1 (sticky): 3 cabang role lengkap terdekat dari outlet hasil
                              Fase 2 — strict 1 pulau, KC diprioritaskan, cache per outlet. */}
                          {(() => {
                            const topRoles = fase3TopRolesMap.get(r.id) || [];
                            const autoIdx = topRoles.findIndex((x) => x.rec.organisasiTujuan === r.organisasiTujuan);
                            const selectedIdx = fase3RoleChoice[r.id] ?? (autoIdx >= 0 ? autoIdx : 0);
                            const tdRole: React.CSSProperties = {
                              position: 'sticky',
                              left: '34px',
                              zIndex: 5,
                              width: '420px',
                              minWidth: '420px',
                              maxWidth: '420px',
                              background: r.fase3Approved ? '#e8f7f5' : '#fafffe',
                              padding: '0.45rem 0.55rem',
                              verticalAlign: 'top',
                              boxShadow: '3px 0 6px -2px rgba(0,0,0,0.06)',
                              borderRight: '2px solid rgba(10,179,156,0.45)',
                              boxSizing: 'border-box',
                            };
                            if (r.fase3Dilewati)
                              return (
                                <td style={tdRole}>
                                  <span style={{ fontSize: '0.7rem', color: '#adb5bd' }}>
                                    Fase 3 dilewati — Mapping Role tidak diikutkan pada analisa ini
                                  </span>
                                </td>
                              );
                            if (topRoles.length === 0)
                              return (
                                <td style={tdRole}>
                                  <span style={{ fontSize: '0.7rem', color: '#adb5bd' }}>
                                    {roleMappingList.length === 0 ? 'Belum ada data Role Mapping — menu ini butuh tab Role Mapping terisi' : 'Belum ada data role lengkap di pulau ini'}
                                  </span>
                                </td>
                              );
                            const rankTheme = [
                              { bg: 'rgba(10,179,156,0.09)', border: '#b7ebe4', text: '#065f46', badge: '#0ab39c', selBg: 'rgba(10,179,156,0.22)', selBorder: '#0ab39c' },
                              { bg: 'rgba(41,156,219,0.07)', border: '#7dd3fc', text: '#0c4a6e', badge: '#299cdb', selBg: 'rgba(41,156,219,0.2)', selBorder: '#299cdb' },
                              { bg: 'rgba(101,89,204,0.07)', border: '#c4b5fd', text: '#312e81', badge: '#6559cc', selBg: 'rgba(101,89,204,0.18)', selBorder: '#6559cc' },
                            ];
                            return (
                              <td style={tdRole}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.32rem' }}>
                                  {topRoles.map((item, rIdx) => {
                                    const role = item.rec;
                                    const isSelected = selectedIdx === rIdx;
                                    const isKc = getUnitCategory(role.organisasiTujuan) === 'KC';
                                    const t = rankTheme[rIdx] || rankTheme[0];
                                    return (
                                      <div
                                        key={`rm-${r.id}-${rIdx}`}
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => setFase3RoleChoice((prev) => ({ ...prev, [r.id]: isSelected ? -1 : rIdx }))}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' || e.key === ' ') setFase3RoleChoice((prev) => ({ ...prev, [r.id]: isSelected ? -1 : rIdx }));
                                        }}
                                        title={`Klik untuk ${isSelected ? 'batalkan pilihan' : 'pilih'} cabang ini${autoIdx === rIdx ? ' — ini role yang kini terpasang' : ''}`}
                                        style={{
                                          background: isSelected ? t.selBg : t.bg,
                                          border: `1.5px solid ${isSelected ? t.selBorder : t.border}`,
                                          borderRadius: '6px',
                                          padding: '0.3rem 0.42rem',
                                          cursor: 'pointer',
                                          outline: 'none',
                                          boxShadow: isSelected ? `0 0 0 2px ${t.selBorder}33` : 'none',
                                        }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.3rem' }}>
                                          <span style={{ flexShrink: 0, width: '16px', height: '16px', borderRadius: '50%', background: isSelected ? t.selBorder : t.badge, color: '#fff', fontSize: '0.6rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                                            {isSelected ? '✓' : rIdx + 1}
                                          </span>
                                          <span style={{ flex: 1, fontSize: '0.7rem', fontWeight: 700, color: t.text, lineHeight: 1.25, wordBreak: 'break-word' }}>
                                            {role.organisasiTujuan}
                                          </span>
                                          {autoIdx === rIdx && !isSelected && (
                                            <span style={{ flexShrink: 0, fontSize: '0.58rem', fontWeight: 700, color: t.badge }}>Terpasang</span>
                                          )}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', paddingLeft: '1.3rem', marginTop: '0.15rem', flexWrap: 'wrap' }}>
                                          <span style={{ fontSize: '0.6rem', fontWeight: 700, padding: '0.04rem 0.28rem', borderRadius: '3px', background: isKc ? 'rgba(64,81,137,0.11)' : 'rgba(41,156,219,0.11)', color: isKc ? '#405189' : '#299cdb' }}>
                                            {isKc ? 'Cabang Utama (KC)' : 'Outlet (KCP)'}
                                          </span>
                                          {item.distanceKm !== null ? (
                                            <span
                                              style={{ fontSize: '0.6rem', fontWeight: 700, color: !item.sameIsland ? '#f06548' : item.distanceKm < 50 ? '#0ab39c' : item.distanceKm < 200 ? '#d68b0c' : '#6c757d', display: 'inline-flex', alignItems: 'center', gap: '0.15rem' }}
                                              title={!item.sameIsland ? 'Peringatan: cabang ini berada di pulau berbeda' : `Estimasi jarak lurus: ${item.distanceKm} km`}
                                            >
                                              <MapPin size={9} />
                                              {item.distanceKm.toLocaleString('id-ID')} km
                                              {!item.sameIsland && ' ⚠️ beda pulau'}
                                            </span>
                                          ) : (
                                            <span style={{ fontSize: '0.6rem', color: '#adb5bd' }}>jarak tidak diketahui</span>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                  {selectedIdx >= 0 && topRoles[selectedIdx] && (
                                    <div style={{ fontSize: '0.62rem', color: '#0ab39c', fontWeight: 600, background: 'rgba(10,179,156,0.07)', borderRadius: '4px', padding: '0.2rem 0.4rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                                      <CheckCircle2 size={11} />
                                      Dipilih: {topRoles[selectedIdx].rec.organisasiTujuan}
                                    </div>
                                  )}
                                  {selectedIdx >= 0 && topRoles[selectedIdx] && autoIdx !== selectedIdx && (
                                    <button
                                      type="button"
                                      onClick={() => applyFase3Role(r, topRoles[selectedIdx].rec)}
                                      disabled={isProcessing}
                                      style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: '0.25rem', padding: '0.22rem 0.6rem', fontSize: '0.7rem', fontWeight: 700, border: '1px solid #0ab39c', borderRadius: '4px', background: '#0ab39c', color: '#fff', cursor: isProcessing ? 'wait' : 'pointer' }}
                                    >
                                      <Check size={11} /> Terapkan Role Ini
                                    </button>
                                  )}
                                </div>
                              </td>
                            );
                          })()}

                          {/* Kolom 2: cabang Master yang terpasang dari Fase 2, kartunya sama
                              seperti kandidat terpilih di tab Fase 2 supaya operator mengenali
                              objek yang sama di kedua tab. */}
                          {(() => {
                            const m = masterByBranchCode.get(String(r.branchCode || p2?.branchCode || '').trim()) || _activeCandMaster;
                            const tdMaster: React.CSSProperties = {
                              width: '400px',
                              minWidth: '400px',
                              maxWidth: '400px',
                              background: r.fase3Approved ? '#e8f7f5' : '#fffdfa',
                              padding: '0.45rem 0.55rem',
                              verticalAlign: 'top',
                              borderRight: '2px solid rgba(247,184,75,0.45)',
                              boxSizing: 'border-box',
                            };
                            if (!m)
                              return (
                                <td style={tdMaster}>
                                  <span style={{ fontSize: '0.7rem', color: '#adb5bd' }}>
                                    {r.namaOutlet ? `${r.namaOutlet} — cabang master tidak ditemukan di Branch Code ${r.branchCode || '-'}` : 'Cabang belum dipilih — selesaikan Fase 2 dulu'}
                                  </span>
                                </td>
                              );
                            const isKcUnit = getUnitCategory(String(m['Nama Outlet'] || m['Sandi Cabang'] || '')) === 'KC';
                            const wil = extractWilayahFromBranchCode(String(m['Branch Code'] || m['Kode Cabang'] || '').trim(), wilayahSettings, r.wilayah);
                            const isKelMatched = !!(r.kelurahan && m.Kelurahan && cleanKelurahan(r.kelurahan) === cleanKelurahan(m.Kelurahan));
                            const isKecMatched = !!(r.kecamatan && m.Kecamatan && cleanKecamatan(r.kecamatan) === cleanKecamatan(m.Kecamatan));
                            const ell = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const };
                            return (
                              <td style={tdMaster}>
                                <div style={{ border: '1px solid rgba(247,184,75,0.4)', borderRadius: '6px', padding: '0.45rem 0.6rem', background: '#ffffff', overflow: 'hidden' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', marginBottom: '0.3rem', flexWrap: 'nowrap', ...ell }}>
                                    <span style={{ padding: '0.1rem 0.38rem', borderRadius: '3px', fontSize: '0.67rem', fontWeight: 700, background: 'rgba(247,184,75,0.15)', color: '#d68b0c', flexShrink: 0 }}>
                                      Cabang Fase 2
                                    </span>
                                    <span style={{ padding: '0.1rem 0.38rem', borderRadius: '3px', fontSize: '0.67rem', fontWeight: 700, background: isKcUnit ? 'rgba(64,81,137,0.11)' : 'rgba(41,156,219,0.11)', color: isKcUnit ? '#405189' : '#299cdb', flexShrink: 0 }}>
                                      {isKcUnit ? 'Cabang Utama (KC)' : 'Outlet (KCP)'}
                                    </span>
                                    {typeof r.fase2JarakKm === 'number' && r.fase2JarakKm > 0 && (
                                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.15rem', fontSize: '0.67rem', fontWeight: 600, color: '#0d9488', background: 'rgba(13,148,136,0.08)', padding: '0.08rem 0.32rem', borderRadius: '3px', flexShrink: 0 }} title="Estimasi jarak dari kelurahan data ini ke cabang">
                                        <MapPin size={9} /> {Number(r.fase2JarakKm).toLocaleString('id-ID')} km
                                      </span>
                                    )}
                                  </div>
                                  <div style={{ fontSize: '0.81rem', fontWeight: 600, color: '#212529', marginBottom: '0.1rem', ...ell }} title={`${m['Sandi Cabang'] || m.Cabang || m.Sandi || '-'}${m['Nama Outlet'] ? ` • ${m['Nama Outlet']}` : ''}`}>
                                    {m['Sandi Cabang'] || m.Cabang || m.Sandi || '-'}
                                    {m['Nama Outlet'] && (
                                      <span style={{ fontSize: '0.73rem', color: '#405189', fontWeight: 500, marginLeft: '0.35rem' }}>• {m['Nama Outlet']}</span>
                                    )}
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', margin: '0.12rem 0 0.22rem', flexWrap: 'nowrap', overflow: 'hidden' }}>
                                    <span className="code-cell" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.69rem', background: '#f3f6f9', color: '#405189', padding: '0.08rem 0.4rem', borderRadius: '3px', border: '1px solid #e9ebec', fontWeight: 600, flexShrink: 0 }} title={`Kode Cabang: ${r.kodeCabang || p2?.kodeCabang || '-'}`}>
                                      <Building2 size={10} /> Branch: <strong>{r.branchCode || p2?.branchCode || '-'}</strong>
                                    </span>
                                    <span className="badge badge-match" style={{ fontSize: '0.69rem', padding: '0.08rem 0.45rem', display: 'inline-flex', alignItems: 'center', gap: '0.2rem', flexShrink: 0 }} title={`Wilayah hasil setting: ${wil.wilayahName || r.wilayah || p2?.wilayah || '-'}`}>
                                      <MapPin size={9} /> {wil.wilayahName || r.wilayah || p2?.wilayah || '-'}
                                    </span>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.69rem', color: '#495057', background: '#f9fbfd', padding: '0.18rem 0.45rem', borderRadius: '4px', border: '1px solid #e9ebec', flexWrap: 'nowrap', ...ell }}>
                                    <span>Kel: <strong style={{ color: isKelMatched ? '#0ab39c' : '#212529' }}>{kapital(m.Kelurahan) || '-'}</strong></span>
                                    {isKelMatched && <span style={{ fontSize: '0.6rem', padding: '0.02rem 0.25rem', borderRadius: '3px', background: 'rgba(10,179,156,0.12)', color: '#0ab39c', fontWeight: 700 }} title="Kelurahan sama persis">✓ Sama</span>}
                                    <span style={{ color: '#ced4da' }}>•</span>
                                    <span>Kec: <strong style={{ color: isKecMatched ? '#3577f1' : '#212529' }}>{kapital(m.Kecamatan) || '-'}</strong></span>
                                    {isKecMatched && <span style={{ fontSize: '0.6rem', padding: '0.02rem 0.25rem', borderRadius: '3px', background: 'rgba(53,119,241,0.1)', color: '#3577f1', fontWeight: 700 }} title="Kecamatan sama persis">✓ Sama</span>}
                                    <span style={{ color: '#ced4da' }}>•</span>
                                    <span>{kapital(m['Dati II']) || '-'}</span>
                                  </div>
                                  <div style={{ fontSize: '0.68rem', color: '#6c757d', marginTop: '0.25rem', ...ell }} title={m.ALAMAT || ''}>
                                    Alamat: {m.ALAMAT || '-'}
                                  </div>
                                </div>
                              </td>
                            );
                          })()}
                          <td className="code-cell" style={{ textAlign: 'center', fontWeight: 700 }} title={r.kodePosKelurahan && r.kodePosKelurahan !== r.kodePosPten ? `Kode pos kelurahan ini sendiri: ${r.kodePosKelurahan}` : undefined}>
                            {r.kodePosPten || r.kodePosKelurahan || '-'}
                          </td>
                          <td style={{ fontWeight: 700 }}>{kapital(r.kelurahan)}</td>
                          <td>{kapital(r.kecamatan)}</td>
                          <td style={{ fontWeight: 600 }} title={kapital(r.kotaPten)}>{kapital(r.kotaPtenMax15 || r.kotaPten)}</td>
                          <td>{kapital(r.provinsi)}</td>
                        </>
                      )}

                      {/* ACTION REVIEW BUTTONS (Appears on ALL tabs) */}
                      <td style={{ textAlign: 'center' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'nowrap', gap: '0.25rem', whiteSpace: 'nowrap' }}>
                          {/* Urutan aksi tab Data Final: Revisi → Detail → Setujui.
                              N0: tidak ada tombol Edit — koreksi data dilakukan di menu Data
                              Master, lalu analisa dijalankan ulang. */}
                          {innerTab === 'BERES' && (
                            <button
                              type="button"
                              onClick={() => setConfirmManualRow(r)}
                              title="Kembalikan baris ini ke tab Perlu Analisa Manual"
                              className="btn-aksi-baris"
                              style={{
                                background: 'rgba(240, 101, 72, 0.1)',
                                border: '1px solid rgba(240, 101, 72, 0.35)',
                                color: '#f06548',
                              }}
                            >
                              <RotateCcw size={12} />
                              <span>Revisi</span>
                            </button>
                          )}
                          {/* N0 butir 4: baris di antrean manual biasanya butuh perbaikan di
                              data master — sediakan pintunya, bukan field edit di sini. */}
                          {innerTab === 'MANUAL' && onBukaMasterCabang && (
                            <button
                              type="button"
                              onClick={onBukaMasterCabang}
                              title="Perbaiki data cabangnya di menu Data Cabang, lalu jalankan ulang fase ini"
                              className="btn-aksi-baris"
                              style={{
                                background: 'rgba(64, 81, 137, 0.1)',
                                border: '1px solid rgba(64, 81, 137, 0.3)',
                                color: '#405189',
                              }}
                            >
                              <Store size={12} />
                              <span>Data Cabang</span>
                            </button>
                          )}
                          {viewTab === 'all' && (
                            <button
                              type="button"
                              onClick={() => setDetailRow(r)}
                              title="Lihat seluruh atribut baris ini beserta hasil analisa tiap fase"
                              className="btn-aksi-baris"
                              style={{
                                background: 'rgba(53, 119, 241, 0.1)',
                                border: '1px solid rgba(53, 119, 241, 0.3)',
                                color: '#3577f1',
                              }}
                            >
                              <Info size={12} />
                              <span>Detail</span>
                            </button>
                          )}
                          {(() => {
                            const diTabManual = innerTab === 'MANUAL';
                            const sudahSetuju = !diTabManual && (
                              viewTab === 'fase1' ? r.fase1Approved :
                              viewTab === 'fase2' ? r.fase2Approved :
                              viewTab === 'fase3' ? r.fase3Approved :
                              r.isFinalApproved
                            );
                            return (
                              <button
                                type="button"
                                onClick={() => {
                                  // Tab manual: "setujui" = barisnya sudah beres, tapi fase
                                  // ini belum diterima — ia pindah ke tab Berhasil Dianalisa.
                                  if (diTabManual) {
                                    onBersihkanManual([r.id]);
                                    showToast(`Baris #${r.no} selesai — pindah ke tab Berhasil Dianalisa.`, 'info');
                                  } else if (viewTab === 'fase1') { onUpdateRow({ ...r, fase1Approved: true }); showToast(`Fase 1 baris #${r.no} disetujui!`); }
                                  else if (viewTab === 'fase2') { onUpdateRow({ ...r, fase2Approved: true }); showToast(`Fase 2 baris #${r.no} disetujui!`); }
                                  else if (viewTab === 'fase3') { onUpdateRow({ ...r, fase3Approved: true }); showToast(`Fase 3 baris #${r.no} disetujui!`); }
                                  else { onApproveSingleRow(r.id); showToast(`Baris #${r.no} (${r.namaOutlet}) disetujui!`); }
                                }}
                                title={diTabManual
                                  ? 'Tandai baris ini sudah diperbaiki → pindah ke tab Berhasil Dianalisa'
                                  : sudahSetuju ? 'Sudah disetujui' : 'Setujui hasil baris ini (OK)'}
                                className={`btn-aksi-baris${viewTab === 'fase1' || viewTab === 'all' ? '' : ' btn-aksi-baris-padat'}`}
                                style={{
                                  background: sudahSetuju ? '#0ab39c' : 'rgba(10, 179, 156, 0.1)',
                                  border: '1px solid rgba(10, 179, 156, 0.3)',
                                  color: sudahSetuju ? '#ffffff' : '#0ab39c',
                                }}
                              >
                                <Check size={12} />
                                {(viewTab === 'fase1' || viewTab === 'all') && <span>Setujui</span>}
                              </button>
                            );
                          })()}
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                  {win.active && win.padBottom > 0 && <tr aria-hidden="true" style={{ height: `${win.padBottom}px` }} />}
                </>
              )}
            </tbody>
          </table>
        </div>

        {/* Master Pagination Footer */}
        {pageSize !== 'ALL' && totalPages > 1 && (
          <div
            className="pagination-row"
            style={{
              flexWrap: 'wrap',
              gap: '0.75rem',
              marginTop: '1rem',
              borderTop: '1px solid #e9ebec',
              paddingTop: '0.75rem',
            }}
          >
            <div style={{ fontSize: '0.78rem', color: '#878a99' }}>
              Halaman <strong style={{ color: '#212529' }}>{page}</strong> dari{' '}
              <strong style={{ color: '#212529' }}>{totalPages}</strong>
            </div>

            <div className="pagination-controls">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setPage(1)}
                disabled={page === 1}
                title="Halaman Pertama"
                style={{ padding: '0.25rem 0.5rem', fontSize: '0.74rem' }}
              >
                <ChevronsLeft size={13} />
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                title="Halaman Sebelumnya"
                style={{ padding: '0.25rem 0.5rem', fontSize: '0.74rem' }}
              >
                <ChevronLeft size={13} />
              </button>
              <span style={{ fontSize: '0.78rem', fontWeight: 700, padding: '0 0.5rem', color: '#405189' }}>
                {page}
              </span>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                title="Halaman Selanjutnya"
                style={{ padding: '0.25rem 0.5rem', fontSize: '0.74rem' }}
              >
                <ChevronRight size={13} />
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setPage(totalPages)}
                disabled={page === totalPages}
                title="Halaman Terakhir"
                style={{ padding: '0.25rem 0.5rem', fontSize: '0.74rem' }}
              >
                <ChevronsRight size={13} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal detail kandidat outlet Fase 2 (engine rekomendasi lama) */}
      <CandidateDetailModal
        isOpen={fase2Detail !== null}
        onClose={() => setFase2Detail(null)}
        wilayahSettings={wilayahSettings}
        data={
          fase2Detail
            ? {
                targetRow: fase2Detail.target,
                candidate: fase2Detail.chosen,
                allCandidates: fase2Detail.rec.candidates,
                recommendationReason: fase2Detail.rec.reason,
              }
            : null
        }
        onApprove={(_no, master) => {
          if (fase2Detail) applyFase2Candidate(fase2Detail.row, master);
          setFase2Detail(null);
        }}
      />

      {/* Modal Setujui Pemetaan Kota Manual */}
      <CityOverrideModal
        isOpen={overrideModal !== null}
        masterCity={overrideModal?.masterCity || ''}
        masterRows={overrideModal?.masterRows || []}
        ptenKota={overrideModal?.ptenKota || ''}
        ptenKodePos={overrideModal?.ptenKodePos || []}
        isProcessing={isProcessing}
        onClose={() => setOverrideModal(null)}
        onConfirm={() => {
          if (!overrideModal || !onApproveCityOverride) return;
          const { masterCity, ptenKota, masterRows } = overrideModal;
          setOverrideModal(null);
          setOverrideDrafts((prev) => {
            const next = { ...prev };
            delete next[cityMatchKey(masterCity)];
            return next;
          });
          showToast(`${masterRows.length.toLocaleString('id-ID')} baris ${kapital(masterCity)} dipetakan ke ${ptenKota} — menganalisa ulang…`);
          onApproveCityOverride(masterCity, ptenKota);
        }}
      />

      {/* Detail baca-saja satu baris (tombol "Detail" di tab Data Final) */}
      <AnalystRowDetailModal
        row={detailRow}
        datiII={detailRow ? kotaKodePosDari(detailRow) : ''}
        kodePosRows={kodePosRows}
        masterRows={masterRows}
        onClose={() => setDetailRow(null)}
      />

      {/* Konfirmasi revisi ke Perlu Analisa Manual (menggantikan window.confirm) */}
      <ConfirmDialog
        isOpen={confirmManualRow !== null}
        icon={<AlertTriangle size={20} />}
        accent="#f7b84b"
        title="Revisi Baris?"
        message={confirmManualRow ? `Baris #${confirmManualRow.no} (${confirmManualRow.namaOutlet || kapital(confirmManualRow.kelurahan)}) akan dikembalikan ke tab “Perlu Analisa Manual” pada fase yang sama.` : ''}
        confirmLabel="Ya, Revisi"
        onConfirm={() => {
          if (!confirmManualRow) return;
          onUpdateRow({ ...confirmManualRow, perluManual: true });
          showToast(`Baris #${confirmManualRow.no} dikembalikan ke tab Perlu Analisa Manual.`, 'info');
          setConfirmManualRow(null);
        }}
        onClose={() => setConfirmManualRow(null)}
      />
    </div>
  );
};
