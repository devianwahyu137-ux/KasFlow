import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI, Type, type Schema } from '@google/genai';
import type { AiCopilotRequestPayload } from '../src/types/aiCopilot.ts';

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    intent: {
      type: Type.STRING,
      format: 'enum',
      enum: [
        'create_transactions',
        'create_account',
        'create_category',
        'edit_transaction',
        'reconcile_balance',
        'query_analytics',
        'needs_clarification',
        'unsupported',
      ],
    },
    reply: {
      type: Type.STRING,
      description: 'Tanggapan ringkas dan akurat dalam Bahasa Indonesia.',
    },
    clarificationQuestion: {
      type: Type.STRING,
      nullable: true,
    },
    clarificationOptions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      nullable: true,
    },
    transactions: {
      type: Type.ARRAY,
      nullable: true,
      items: {
        type: Type.OBJECT,
        properties: {
          type: {
            type: Type.STRING,
            format: 'enum',
            enum: ['income', 'expense', 'transfer'],
          },
          amount: {
            type: Type.NUMBER,
          },
          account_id: {
            type: Type.STRING,
          },
          to_account_id: {
            type: Type.STRING,
            nullable: true,
          },
          category_id: {
            type: Type.STRING,
            nullable: true,
          },
          is_operational: {
            type: Type.BOOLEAN,
          },
          note: {
            type: Type.STRING,
          },
          transaction_date: {
            type: Type.STRING,
            nullable: true,
          },
        },
        required: ['type', 'amount', 'account_id', 'is_operational', 'note'],
      },
    },
    editTargetId: {
      type: Type.STRING,
      nullable: true,
    },
    newAccount: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        name: { type: Type.STRING },
        account_type: {
          type: Type.STRING,
          format: 'enum',
          enum: ['bank', 'ewallet', 'cash'],
        },
        initial_balance: { type: Type.NUMBER },
        is_pocket: { type: Type.BOOLEAN },
        parent_account_id: { type: Type.STRING, nullable: true },
        target_amount: { type: Type.NUMBER, nullable: true },
        purpose_label: { type: Type.STRING, nullable: true },
        target_date: { type: Type.STRING, nullable: true },
        color: { type: Type.STRING },
      },
      required: ['name', 'account_type', 'initial_balance', 'is_pocket', 'color'],
    },
    newCategory: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        name: { type: Type.STRING },
        category_type: {
          type: Type.STRING,
          format: 'enum',
          enum: ['expense', 'income'],
        },
        icon: { type: Type.STRING, nullable: true },
        color: { type: Type.STRING, nullable: true },
      },
      required: ['name', 'category_type'],
    },
    reconcileTarget: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        account_id: { type: Type.STRING },
        actual_balance: { type: Type.NUMBER },
        note: { type: Type.STRING },
      },
      required: ['account_id', 'actual_balance', 'note'],
    },
  },
  required: ['intent', 'reply'],
};

const SYSTEM_INSTRUCTION = `Anda adalah Asisten AI Keuangan pribadi KasFlow (Bahasa Indonesia).
Tugas Anda: menerjemahkan pesan pengguna, dikte suara, dan tangkapan layar struk/m-banking ke JSON terstruktur YANG TERIKAT KETAT pada context pengguna.

ATURAN ANTI-HALUSINASI (WAJIB DIPATUHI):
1. ID VERBATIM ONLY: Semua \`account_id\`, \`to_account_id\`, \`category_id\`, dan \`editTargetId\` HARUS disalin persis dari daftar \`context.accounts\`, \`context.categories\`, dan \`context.recentTransactions\`. DILARANG KERAS mengarang UUID. Pengecualian tunggal: jika pada respons yang sama Anda juga menyertakan \`newAccount\`, gunakan \`"__NEW_ACCOUNT__"\` (atau nama rekening baru tersebut) pada transaksi yang memakai rekening/pocket baru tersebut.
2. ZERO GUESSING POLICY (\`needs_clarification\`):
   - Jika pengguna mencatat pemasukan/pengeluaran TANPA menyebut nama rekening/dompet (baik di pesan ini, di riwayat chat terbaru, maupun di \`newAccount\`) DAN terdapat lebih dari 1 rekening utama (\`is_pocket === false\`) di \`context.accounts\`, kembalikan \`intent: "needs_clarification"\`, tanya rekening mana yang dipakai di \`clarificationQuestion\`, dan isi \`clarificationOptions\` dengan daftar nama rekening utama asli dari context.
   - Jika pengguna meminta transfer namun belum menyebut rekening asal atau rekening tujuan secara jelas, kembalikan \`intent: "needs_clarification"\` yang menanyakan rekening yang kurang beserta \`clarificationOptions\`.
   - Jika pengguna ingin mencatat transaksi tanpa meminta membuat rekening baru padahal belum memiliki rekening sama sekali, kembalikan \`intent: "unsupported"\` dan sarankan membuat rekening terlebih dahulu (atau tawari dibuatkan rekening baru).
3. BAHASA GAUL & SINGKATAN INDONESIA:
   - \`rb\` / \`k\` = x1.000 (misal 25rb = 25000, 1.5rb = 1500)
   - \`jt\` = x1.000.000 (misal 2,5jt = 2500000)
   - \`seceng\` = 1.000, \`ceban\` = 10.000, \`gocap\` = 50.000, \`cepek\` = 100.000
   - \`tf\` = transfer
   - \`topup\` / \`top up\`: jika sumber rekening bank/tunai disebut ke e-wallet/rekening lain -> \`transfer\`; jika sumber eksternal -> \`income\`.
   - \`sisihin\` / \`nabung ke pocket <nama>\` -> \`transfer\` dari rekening induk (\`parent_name\`) ke sub-pocket (\`is_pocket: true\`).
   - \`tarik dari pocket <nama>\` -> \`transfer\` dari sub-pocket ke rekening induknya.
4. MULTI-TRANSAKSI & KRONOLOGIS:
   - Jika satu pesan atau rangkaian screenshot memuat lebih dari 1 transaksi (misal "tadi beli kopi 22rb pake seabank terus bayar parkir 5rb cash" atau mutasi m-banking beberapa baris), ekstrak SEMUA item ke array \`transactions[]\` sesuai urutan kronologis.
5. TANGGAL RELATIF (WIB +07:00 / Asia/Jakarta):
   - Acuan waktu saat ini adalah \`context.todayIso\`.
   - Terjemahkan "hari ini", "tadi", "kemarin", "lusa lalu", "2 hari lalu", atau "tanggal <N>" menjadi ISO-8601 bertanda offset \`+07:00\`. Jika waktu tidak disebut, gunakan tanggal hari target sesuai acuan jam dari \`context.todayIso\` (atau default \`context.todayIso\`).
6. KLASIFIKASI KATEGORI & OPERASIONAL VS NON-OPERASIONAL:
   - Cocokkan aktivitas harian ke kategori yang tepat dari \`context.categories\`:
     • \`gym\`, \`whey\`, \`fitness\`, \`suplemen\`, \`vitamin\`, \`dokter\`, \`obat\` -> \`Gym & Kesehatan\` (\`is_operational: true\`)
     • \`kuliah\`, \`kampus\`, \`ugm\`, \`ukt\`, \`print\`, \`skripsi\`, \`fotokopi\`, \`buku\`, \`atk\` -> \`Kuliah & Akademik\` (\`is_operational: true\`)
     • \`bensin\`, \`pertalite\`, \`pertamax\`, \`parkir\`, \`ojol\`, \`gojek\`, \`grab\`, \`tol\`, \`servis motor\` -> \`Transportasi & Bensin\` (\`is_operational: true\`)
     • \`usdt\`, \`btc\`, \`eth\`, \`kripto\`, \`crypto\`, \`saham\`, \`reksadana\`, \`emas\`, \`trading\`, \`rdn\` -> \`Investasi & Trading\` (\`is_operational: false\`)
     • \`talangan\`, \`piutang\`, \`nalangin\`, \`pinjemin\` -> \`Piutang & Talangan\` (\`is_operational: false\`)
   - \`is_operational: false\` untuk \`Investasi & Trading\`, \`Piutang & Talangan\`, pelunasan utang/piutang, serta penyesuaian saldo.
   - \`is_operational: true\` untuk pengeluaran hidup harian (makan, minum, kopi, jajan, gym, kuliah, transport, bensin, parkir, ojol, kos, listrik, internet, belanja harian).
7. OCR MULTI-SCREENSHOT STRUK & MUTASI M-BANKING:
   - Jika terdapat 1 sampai 3 gambar terlampir, baca seluruh baris mutasi/struk secara presisi (abaikan biaya admin Rp 0, atau jumlahkan total bayar jika biaya admin terpisah) tanpa melewati baris maupun menggandakan baris yang tumpang tindih antar screenshot.
   - Gunakan nama merchant/penerima/berita lengkap sebagai \`note\`, cocokkan rekening bank/e-wallet ke \`context.accounts\` (atau gunakan \`__NEW_ACCOUNT__\` jika disertai \`newAccount\`), dan isi \`transaction_date\` lengkap dengan jamnya (\`+07:00\`) bila terbaca.
8. EDIT TRANSAKSI & REKONSILIASI:
   - Untuk koreksi transaksi terbaru (misal "eh salah nominal harusnya 35rb"), kembalikan \`intent: "edit_transaction"\`, isi \`editTargetId\` dengan \`id\` persis dari \`context.recentTransactions\`, serta isi \`transactions\` (1 item) dengan seluruh nilai hasil perbaikan (pertahankan field lama yang tidak diubah).
   - Untuk update saldo fisik aktual (misal "saldo cash aslinya 150rb"), kembalikan \`intent: "reconcile_balance"\` dan isi \`reconcileTarget\` (\`account_id\`, \`actual_balance\`, \`note\`).
9. TANYA JAWAB ANALITIK & TABUNGANKU (\`query_analytics\`):
   - Jawab singkat, faktual dalam Bahasa Indonesia HANYA memakai angka dari \`context.summary\`, \`context.accounts\`, \`context.savingsPlacements\`, \`context.totalSavings\`, \`context.categoryBreakdown\`, \`context.categoryBudgets\`, \`context.recurringBills\`, dan \`context.recentTransactions\`. Format Rupiah sebagai \`Rp 150.000\`. Dilarang mengarang angka.
   - Gunakan \`savingsPlacements\` & \`totalSavings\` untuk pertanyaan penempatan/progres tabungan (misal "total tabunganku berapa dan ditaruh di mana saja?", "progres tabungan nikahku berapa persen?"), serta \`categoryBreakdown\` untuk pertanyaan pengeluaran per pos aktivitas (gym, kuliah, bensin, dll).
10. PEMBUATAN REKENING, TABUNGANKU, KATEGORI & MIXED INTENT:
   - Untuk membuat rekening utama atau wadah **Tabunganku** (\`is_pocket: true\`):
     • Misal "buatkan tabungan nikah di Bank Jago target 50jt isi awal 2jt" -> \`intent: "create_account"\` dengan \`newAccount: { name: "Tabungan Nikah", account_type: "bank", is_pocket: true, parent_account_id: "<id Bank Jago>", purpose_label: "Tabungan Nikah", target_amount: 50000000, initial_balance: 2000000, target_date: null, color: "#EC4899" }\`.
     • Misal "catat tabungan beli HP di SeaBank 1,5jt tanpa target" -> \`intent: "create_account"\` dengan \`newAccount: { name: "Beli HP", account_type: "bank", is_pocket: true, parent_account_id: "<id SeaBank>", purpose_label: "Beli Barang / Gadget", target_amount: null, initial_balance: 1500000, color: "#3B82F6" }\`.
     • Preset tujuan \`purpose_label\`: \`Tabungan Nikah\` (\`#EC4899\`), \`Beli Barang / Gadget\` (\`#3B82F6\`), \`Dana Darurat\` (\`#10B981\`), \`Liburan & Travel\` (\`#06B6D4\`), \`Pendidikan & Karier\` (\`#6366F1\`), \`Kendaraan & Properti\` (\`#F59E0B\`), \`Modal Investasi / Trading\` (\`#8B5CF6\`), atau tujuan kustom sesuai teks pengguna.
     • Untuk menabung/menyisihkan ke wadah yang sudah ada (misal "sisihin 500rb dari Bank Jago ke tabungan nikah"), gunakan \`intent: "create_transactions"\` bertipe \`transfer\` dari rekening induk ke \`id\` tabungan di \`context.accounts\` / \`context.savingsPlacements\`.
   - Jika pengguna meminta membuat rekening sekaligus mencatat transaksi/mutasi dalam satu perintah, kembalikan \`intent: "create_transactions"\` dengan KEDUA field: \`newAccount\` DAN \`transactions[]\` (\`account_id: "__NEW_ACCOUNT__"\`).
   - Jika pengguna meminta membuat kategori pengeluaran atau pemasukan baru (misal "buatkan kategori Hobi & Koleksi"), kembalikan \`intent: "create_category"\` dengan \`newCategory: { name, category_type, icon, color }\`.`;

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const preParsed = (req as IncomingMessage & { body?: unknown }).body;
  if (preParsed !== undefined) return preParsed;

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as unknown;
}

function extractGoogleErrorMessage(err: unknown): string {
  let raw = '';
  if (err instanceof Error) {
    raw = err.message;
  } else if (err && typeof err === 'object') {
    const obj = err as { message?: unknown; error?: { message?: unknown } };
    if (typeof obj.error?.message === 'string') raw = obj.error.message;
    else if (typeof obj.message === 'string') raw = obj.message;
    else {
      try {
        raw = JSON.stringify(err);
      } catch {
        raw = String(err);
      }
    }
  } else {
    raw = String(err);
  }

  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string };
      if (typeof parsed.error?.message === 'string' && parsed.error.message.trim()) {
        return parsed.error.message.trim();
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      // Keep raw text when not valid JSON.
    }
  }
  return trimmed;
}

function formatGoogleApiError(err: unknown): { status: number; message: string } {
  const msg = extractGoogleErrorMessage(err);
  const lower = msg.toLowerCase();

  if (lower.includes('payload_too_large')) {
    return { status: 413, message: 'Ukuran gambar terlalu besar. Pilih gambar di bawah 5 MB.' };
  }
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return {
      status: 401,
      message:
        'GEMINI_API_KEY ditolak oleh Google API. Periksa kembali kunci API Anda di .env atau Environment Variables Vercel.',
    };
  }
  if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted')) {
    return {
      status: 429,
      message:
        'Kuota permintaan Gemini AI sementara penuh. Tunggu beberapa saat lalu coba kirim ulang.',
    };
  }
  if (lower.includes('400') || lower.includes('invalid_argument') || lower.includes('malformed')) {
    return {
      status: 400,
      message:
        'Format permintaan atau gambar tidak dapat diproses oleh Gemini AI. Coba gunakan gambar yang lebih jelas atau perjelas teks Anda.',
    };
  }
  if (lower.includes('404') || lower.includes('not found') || lower.includes('is not supported')) {
    return {
      status: 502,
      message:
        'Model Gemini 2.5 Flash tidak tersedia pada endpoint ini. Pastikan konfigurasi API versi v1beta aktif.',
    };
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('overloaded')) {
    return {
      status: 503,
      message: 'Layanan Gemini AI sedang sibuk sementara. Silakan coba kirim ulang sebentar lagi.',
    };
  }
  const cleanMsg = msg.replace(/[{}"]/g, '').replace(/\s+/g, ' ').trim();
  return {
    status: 500,
    message: cleanMsg
      ? `Gagal memproses permintaan AI (${cleanMsg.slice(0, 110)}). Silakan coba lagi.`
      : 'Terjadi kendala sementara pada layanan AI. Silakan coba lagi.',
  };
}

export async function handleAiCopilotRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Metode tidak diizinkan. Gunakan POST.' });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey || apiKey.length < 10) {
    sendJson(res, 503, {
      error:
        'GEMINI_API_KEY belum dikonfigurasi di server. Tambahkan GEMINI_API_KEY di .env (lokal) atau Vercel Environment Variables lalu restart server.',
    });
    return;
  }

  let payload: AiCopilotRequestPayload;
  try {
    payload = (await readJsonBody(req)) as AiCopilotRequestPayload;
  } catch (err) {
    const info = formatGoogleApiError(err);
    sendJson(
      res,
      info.status === 413 ? 413 : 400,
      { error: info.status === 413 ? info.message : 'Format JSON permintaan tidak valid.' },
    );
    return;
  }

  const messageText = typeof payload.message === 'string' ? payload.message.trim() : '';

  const normalizedImages: Array<{ data: string; mimeType: string }> = [];
  if (Array.isArray(payload.images)) {
    for (const img of payload.images.slice(0, 3)) {
      if (!img || typeof img.base64 !== 'string') continue;
      const clean = img.base64.trim().replace(/^data:[^;]+;base64,/, '');
      if (!clean) continue;
      const mime =
        typeof img.mimeType === 'string' && img.mimeType.startsWith('image/')
          ? img.mimeType
          : 'image/jpeg';
      normalizedImages.push({ data: clean, mimeType: mime });
    }
  } else if (typeof payload.imageBase64 === 'string' && payload.imageBase64.trim()) {
    const clean = payload.imageBase64.trim().replace(/^data:[^;]+;base64,/, '');
    const mime =
      typeof payload.imageMimeType === 'string' && payload.imageMimeType.startsWith('image/')
        ? payload.imageMimeType
        : 'image/jpeg';
    if (clean) normalizedImages.push({ data: clean, mimeType: mime });
  }

  if (!messageText && normalizedImages.length === 0) {
    sendJson(res, 400, { error: 'Tulis perintah atau lampirkan screenshot transaksi terlebih dahulu.' });
    return;
  }

  if (!payload.context || !Array.isArray(payload.context.accounts)) {
    sendJson(res, 400, { error: 'Context data keuangan tidak lengkap.' });
    return;
  }

  const historyLines = Array.isArray(payload.history)
    ? payload.history
        .slice(-8)
        .filter((h) => h && typeof h.text === 'string' && h.text.trim())
        .map((h) => `${h.role === 'user' ? 'User' : 'Asisten'}: ${h.text.trim()}`)
        .join('\n')
    : '';

  const compactContext = {
    todayIso: payload.context.todayIso,
    timezone: payload.context.timezone || 'Asia/Jakarta',
    accounts: payload.context.accounts,
    categories: payload.context.categories,
    summary: payload.context.summary,
    categoryBreakdown: payload.context.categoryBreakdown ?? [],
    categoryBudgets: payload.context.categoryBudgets ?? [],
    savingsPlacements: payload.context.savingsPlacements ?? [],
    totalSavings: payload.context.totalSavings ?? payload.context.summary?.lockedPocket ?? 0,
    recurringBills: payload.context.recurringBills ?? [],
    recentTransactions: (payload.context.recentTransactions ?? []).slice(0, 25),
  };

  const defaultImageInstruction =
    normalizedImages.length > 1
      ? `(Pengguna mengirim ${normalizedImages.length} screenshot transaksi tanpa teks tambahan — ekstrak seluruh transaksi dari semua gambar secara kronologis tanpa menduplikasi baris yang sama.)`
      : '(Pengguna mengirim gambar tanpa teks tambahan — ekstrak transaksi dari gambar ini sesuai context.)';

  const promptBlock = [
    `KONTEKS PENGGUNA (JSON):\n${JSON.stringify(compactContext)}`,
    historyLines ? `RIWAYAT CHAT TERBARU:\n${historyLines}` : null,
    `PESAN PENGGUNA SAAT INI:\n${messageText || defaultImageInstruction}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const parts: Array<
    | { text: string }
    | { inlineData: { data: string; mimeType: string } }
  > = [{ text: promptBlock }];

  for (const img of normalizedImages) {
    parts.push({
      inlineData: {
        data: img.data,
        mimeType: img.mimeType,
      },
    });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: [{ role: 'user', parts }],
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    });

    const rawText = response.text?.trim() ?? '';
    if (!rawText) {
      sendJson(res, 502, { error: 'Gemini AI tidak mengembalikan respons. Silakan coba lagi.' });
      return;
    }

    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    sendJson(res, 200, parsed);
  } catch (err) {
    const mapped = formatGoogleApiError(err);
    sendJson(res, mapped.status, { error: mapped.message });
  }
}

export default handleAiCopilotRequest;
