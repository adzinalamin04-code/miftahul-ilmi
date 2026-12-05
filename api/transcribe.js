 export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
 
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Gunakan POST' });
 
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    return res.status(500).json({ error: 'GEMINI_API_KEY belum dipasang di Vercel.' });
  }
 
  try {
    const {
      videoId,
      manualTranscript,
      mode,
      outputType,
      customTheme,
      khutbah1Minutes,
      khutbah2Minutes,
      timeMode,
      startTime,
      endTime
    } = req.body || {};
 
    const toSeconds = (str) => {
      if (!str) return 0;
      const parts = String(str).trim().split(':').map(Number);
      if (parts.some(isNaN)) return 0;
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      return parts[0] || 0;
    };
 
    const formatMMSS = (sec) => {
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    };
 
    const startSec = timeMode === 'range' ? toSeconds(startTime) : 0;
    const endSec = timeMode === 'range' ? toSeconds(endTime) : Infinity;
 
    if (timeMode === 'range' && endSec <= startSec) {
      return res.status(400).json({ error: 'Menit selesai harus lebih besar dari menit mulai.' });
    }
 
    let rawTranscript = '';
    let trackLanguage = 'id';
 
    const cleanedManual = String(manualTranscript || '').trim();
    if (cleanedManual.length > 0) {
      rawTranscript = cleanedManual.slice(0, 45000);
      trackLanguage = 'teks manual';
    } else {
      if (!videoId) {
        return res.status(400).json({ error: 'ID Video YouTube tidak valid.' });
      }
 
      const SUPADATA_API_KEY = process.env.SUPADATA_API_KEY;
      if (!SUPADATA_API_KEY) {
        return res.status(400).json({
          error: 'SUPADATA_API_KEY belum dipasang di Vercel untuk ambil subtitle otomatis.'
        });
      }
 
      const ytUrl = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
      const supaRes = await fetch(
        `https://api.supadata.ai/v1/youtube/transcript?url=${ytUrl}&text=false`,
        {
          headers: {
            'x-api-key': SUPADATA_API_KEY
          }
        }
      );
 
      const supaData = await supaRes.json();
      if (!supaRes.ok) {
        return res.status(supaRes.status).json({
          error: supaData?.message || 'Gagal mengambil transkrip dari Supadata.'
        });
      }
 
      trackLanguage = supaData?.lang || 'id';
      const chunks = Array.isArray(supaData?.content) ? supaData.content : [];
      const lines = [];
 
      for (const item of chunks) {
        const sec = typeof item.offset === 'number' ? item.offset / 1000 : 0;
        if (sec < startSec || sec > endSec) continue;
        const txt = String(item.text || '').replace(/\s+/g, ' ').trim();
        if (txt) lines.push(`[${formatMMSS(sec)}] ${txt}`);
      }
 
      if (lines.length === 0) {
        return res.status(400).json({
          error: 'Tidak ada teks transkrip pada rentang menit tersebut atau video tidak memiliki transkrip.'
        });
      }
 
      rawTranscript = lines.join('\n').slice(0, 45000);
    }
 
    const k1Min = Math.max(2, Math.min(60, Number(khutbah1Minutes) || 10));
    const k2Min = Math.max(2, Math.min(60, Number(khutbah2Minutes) || 5));
    const k1Words = k1Min * 130;
    const k2Words = k2Min * 130;
    const cleanedTheme = String(customTheme || '').trim();
 
    let prompt = '';
 
    if (outputType === 'khutbah') {
      const styleRule =
        mode === 'apa_adanya'
          ? 'Gunakan gaya penyampaian lisan khutbah yang lugas, hangat, dan langsung menyentuh hati jamaah tanpa bertele-tele.'
          : 'Gunakan bahasa Indonesia khutbah yang fasih, runtut, berwibawa, dan mudah diikuti jamaah.';
 
      prompt = `Kamu adalah penyusun naskah khutbah Jumat berbasis manhaj Ahlus Sunnah wal Jama'ah (Salaf).
Susunlah naskah khutbah Jumat yang PANJANG, RINCI, dan TUNTAS sesuai durasi yang diminta dengan memadukan:
1. Pokok pembahasan dan faedah dari TRANSKRIP SUMBER di bawah ini.
2. Tema/fokus tambahan dari khatib: ${cleanedTheme ? `"${cleanedTheme}"` : '(Sesuaikan dengan tema utama transkrip sumber)'}.
3. Dalil Al-Qur'an, hadits shahih, dan faedah ulama/manhaj Sunnah yang relevan dan selaras dengan tema tersebut.
 
${styleRule}
 
TARGET PANJANG & STRUKTUR WAJIB (JANGAN DIRINGKAS TERLALU PENDEK):
- **Khutbah Pertama** (target durasi ${k1Min} menit, tulis uraian yang panjang sekitar ${k1Words} kata dengan beberapa sub-pembahasan, contoh nyata, dan dalil pendukung):
  * Pembukaan khutbah (hamdalah, syahadat, shalawat, dan wasiat takwa).
  * Uraian utama yang memadukan isi transkrip video dan fokus tema "${cleanedTheme || 'materi utama'}", diperkuat ayat/hadits/faedah Sunnah.
  * Penutup khutbah pertama dan duduk sejenak di antara dua khutbah.
- **Khutbah Kedua** (target durasi ${k2Min} menit, tulis uraian yang cukup panjang sekitar ${k2Words} kata):
  * Pembukaan khutbah kedua (hamdalah & shalawat).
  * Penguatan/aplikasi praktis/peringatan penutup bertema Sunnah dan "${cleanedTheme || 'materi utama'}".
  * Doa untuk kaum muslimin dan penutup khutbah.
 
ATURAN PENULISAN NASKAH KHUTBAH:
- Jangan menuliskan tanda [[MM:SS]] di tengah kalimat naskah khutbah; sertakan saja rujukan ayat/hadits/kitab dengan jelas dan sertakan daftar rujukan/menit pada array "dalils".
- Kembalikan HANYA JSON murni (tanpa blok markdown \`\`\`json) dengan struktur persis berikut:
{
  "title": "Judul Khutbah Jumat",
  "summary": "Ringkasan singkat isi khutbah pertama & kedua (2-3 kalimat)",
  "articleHtml": "<h3>Khutbah Pertama (${k1Min} Menit)</h3>...<h3>Khutbah Kedua (${k2Min} Menit)</h3>...",
  "dalils": [
    {
      "timestamp": "14:34",
      "seconds": 874,
      "reference": "QS. Al-Baqarah: 267 / HR. Bukhari",
      "arabic": "نص عربي مشكول",
      "note": "Kaitan dalil dengan khutbah atau menit video"
    }
  ]
}
 
TRANSKRIP SUMBER:
${rawTranscript}`;
    } else {
      const modeInstruction =
        mode === 'apa_adanya'
          ? `MODE "APA ADANYA":
- Pertahankan gaya bahasa, diksi, sapaan, dan alur penyampaian asli sang ustadz.
- Rapikan hanya tanda baca, huruf kapital, dan pembagian paragraf/subjudul agar nyaman dibaca tanpa mengubah gaya tutur pembicara.`
          : `MODE "DENGAN PENYESUAIAN":
- Ubah kalimat lisan/tidak baku menjadi bahasa Indonesia tulis yang baku, mengalir, dan rapi sesuai kaidah KBBI.
- Buang kata-kata berulang, gumaman (seperti "ee", "nah", "apa namanya"), atau pengulangan kalimat lisan yang tidak perlu tanpa mengurangi makna ilmiah.
- Lengkapi kutipan ayat Al-Qur'an atau hadits yang dibacakan ustadz dengan teks Arab berharakat lengkap serta keterangan rujukan (Nama Surah & Nomor Ayat, atau Perawi & Nomor Hadits).`;
 
      const themeNote = cleanedTheme
        ? `\nFOKUS TEMA TAMBAHAN: Tekankan dan soroti aspek "${cleanedTheme}" dalam struktur pembahasan.`
        : '';
 
      prompt = `Kamu adalah penyunting transkrip kajian Islam ilmiah berbahasa Indonesia.
Ubah transkrip kajian berikut menjadi artikel kajian yang terstruktur rapi dan lengkap (memiliki Judul Artikel, Pendahuluan singkat, Subjudul pembahasan, Poin-poin penting, dan Kesimpulan).
${themeNote}
 
${modeInstruction}
 
ATURAN VERIFIKASI DALIL & TIMESTAMP (WAJIB):
- Setiap kali dalam artikel muncul kutipan ayat Al-Qur'an, hadits, atau perkataan ulama yang dibacakan ustadz, sertakan penanda waktu kemunculannya di video dengan format persis: [[MM:SS]] (contoh: [[14:34]]). Jika teks tidak memiliki penanda menit, gunakan [[00:00]].
- Kembalikan HANYA JSON murni (tanpa blok markdown \`\`\`json) dengan struktur persis berikut:
{
  "title": "Judul Artikel Kajian",
  "summary": "Ringkasan singkat isi pembahasan 2-3 kalimat",
  "articleHtml": "<p>Isi artikel lengkap dalam HTML bersih menggunakan tag <h3>, <p>, <ul>, <li>, <strong>, dan untuk teks Arab gunakan <div dir='rtl' class='arabic-box'>...</div> serta sisipkan penanda waktu [[MM:SS]] tepat di sebelah keterangan dalil</p>",
  "dalils": [
    {
      "timestamp": "14:34",
      "seconds": 874,
      "reference": "QS. Al-Baqarah: 267",
      "arabic": "يَا أَيُّهَا الَّذِينَ آمَنُوا أَنْفِقُوا مِنْ طَيِّبَاتِ مَا كَسَبْتُمْ...",
      "note": "Konteks pembahasan dalil pada menit tersebut"
    }
  ]
}
 
TRANSKRIP:
${rawTranscript}`;
    }
 
    const modelName = 'gemini-3.5-flash-lite';
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let geminiRes = null;
    let geminiData = null;
 
    for (let attempt = 1; attempt <= 3; attempt++) {
      geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: mode === 'apa_adanya' ? 0.25 : 0.35,
              maxOutputTokens: 8192,
              responseMimeType: 'application/json'
            }
          })
        }
      );
 
      geminiData = await geminiRes.json();
      if (geminiRes.ok) break;
 
      if ((geminiRes.status === 503 || geminiRes.status === 429) && attempt < 3) {
        await sleep(900 * attempt);
        continue;
      }
      break;
    }
 
    if (!geminiRes || !geminiRes.ok) {
      const msg =
        geminiRes?.status === 503 || geminiRes?.status === 429
          ? 'Server Gemini sedang padat (high demand). Silakan tunggu sebentar lalu klik proses lagi.'
          : geminiData?.error?.message || 'Gagal memproses di Gemini API.';
      return res.status(geminiRes?.status || 500).json({ error: msg });
    }
 
    const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);
 
    return res.status(200).json({
      videoId: videoId || '',
      trackLanguage,
      ...parsed
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Terjadi kesalahan pada server transkrip.' });
  }
}
