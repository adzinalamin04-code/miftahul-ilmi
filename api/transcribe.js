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
    const { videoId, manualTranscript, mode, timeMode, startTime, endTime } = req.body || {};
 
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
 
      // 1. Ambil daftar captionTracks lewat YouTube Innertube Player API (Android client)
      let tracks = null;
      const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'com.google.android.youtube/19.29.37 (Linux; U; Android 14; en_US) gzip'
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'ANDROID',
              clientVersion: '19.29.37',
              androidSdkVersion: 34,
              hl: 'id',
              gl: 'ID'
            }
          },
          videoId
        })
      });
 
      if (playerRes.ok) {
        const playerJson = await playerRes.json();
        tracks = playerJson?.captions?.playerCaptionsTracklistRenderer?.captionTracks || null;
      }
 
      // 2. Fallback: coba ambil dari halaman watch jika Innertube kosong
      if (!tracks || tracks.length === 0) {
        const watchRes = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8'
          }
        });
        const html = await watchRes.text();
        const match = html.match(/"captionTracks":(\[.*?\])/);
        if (match) {
          tracks = JSON.parse(match[1]);
        }
      }
 
      if (!tracks || tracks.length === 0) {
        return res.status(404).json({
          error: 'Video ini tidak memiliki subtitle/CC atau akses subtitle dibatasi YouTube untuk server ini.'
        });
      }
 
      const track =
        tracks.find((t) => t.languageCode === 'id') ||
        tracks.find((t) => t.languageCode?.startsWith('id')) ||
        tracks.find((t) => t.languageCode?.startsWith('ar')) ||
        tracks[0];
 
      if (!track?.baseUrl) {
        return res.status(404).json({ error: 'Track subtitle tidak ditemukan.' });
      }
 
      const subUrl = track.baseUrl.includes('fmt=') ? track.baseUrl : `${track.baseUrl}&fmt=json3`;
      const subRes = await fetch(subUrl);
      const subText = await subRes.text();
 
      const lines = [];
      if (subText.trim().startsWith('{')) {
        const subJson = JSON.parse(subText);
        for (const ev of subJson.events || []) {
          if (!ev.segs) continue;
          const sec = (ev.tStartMs || 0) / 1000;
          if (sec < startSec || sec > endSec) continue;
 
          const text = ev.segs
            .map((s) => s.utf8 || '')
            .join('')
            .replace(/\s+/g, ' ')
            .trim();
 
          if (text) lines.push(`[${formatMMSS(sec)}] ${text}`);
        }
      } else {
        // Parsing jika format XML <text start="..." dur="...">
        const regex = /<text start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
        let m;
        while ((m = regex.exec(subText)) !== null) {
          const sec = parseFloat(m[1]) || 0;
          if (sec < startSec || sec > endSec) continue;
          const clean = m[2]
            .replace(/<[^>]+>/g, '')
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/\s+/g, ' ')
            .trim();
          if (clean) lines.push(`[${formatMMSS(sec)}] ${clean}`);
        }
      }
 
      if (lines.length === 0) {
        return res.status(400).json({
          error: 'Tidak ada teks subtitle pada rentang menit tersebut.'
        });
      }
 
      rawTranscript = lines.join('\n').slice(0, 45000);
      trackLanguage = track.languageCode || 'id';
    }
 
    const modeInstruction =
      mode === 'apa_adanya'
        ? `MODE "APA ADANYA":
- Pertahankan gaya bahasa, diksi, sapaan, dan alur penyampaian asli sang ustadz.
- Rapikan hanya tanda baca, huruf kapital, dan pembagian paragraf/subjudul agar nyaman dibaca tanpa mengubah gaya tutur pembicara.`
        : `MODE "DENGAN PENYESUAIAN":
- Ubah kalimat lisan/tidak baku menjadi bahasa Indonesia tulis yang baku, mengalir, dan rapi sesuai kaidah KBBI.
- Buang kata-kata berulang, gumaman (seperti "ee", "nah", "apa namanya"), atau pengulangan kalimat lisan yang tidak perlu tanpa mengurangi makna ilmiah.
- Lengkapi kutipan ayat Al-Qur'an atau hadits yang dibacakan ustadz dengan teks Arab berharakat lengkap serta keterangan rujukan (Nama Surah & Nomor Ayat, atau Perawi & Nomor Hadits).`;
 
    const prompt = `Kamu adalah penyunting transkrip kajian Islam ilmiah berbahasa Indonesia.
Ubah transkrip kajian berikut menjadi artikel kajian yang terstruktur rapi (memiliki Judul Artikel, Pendahuluan singkat, Subjudul pembahasan, Poin-poin penting, dan Kesimpulan).
 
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
 
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: mode === 'apa_adanya' ? 0.2 : 0.3,
            responseMimeType: 'application/json'
          }
        })
      }
    );
 
    const geminiData = await geminiRes.json();
    if (!geminiRes.ok) {
      return res.status(geminiRes.status).json({
        error: geminiData.error?.message || 'Gagal memproses artikel di Gemini API.'
      });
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
