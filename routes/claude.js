const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');
const router = express.Router();

const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-4-20250514';

function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY is not configured');
  }
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
}

// GET /api/claude/status
router.get('/status', async (req, res) => {
  try {
    if (!process.env.ANTHROPIC_API_KEY) {
      return res.json({ connected: false, error: 'ANTHROPIC_API_KEY not set' });
    }
    const client = getClient();
    await client.messages.create({
      model: MODEL,
      max_tokens: 5,
      messages: [{ role: 'user', content: 'Hi' }],
    });
    res.json({ connected: true, model: MODEL });
  } catch (err) {
    res.json({ connected: false, error: err.message });
  }
});

// POST /api/claude/clean-notes
// Takes raw voice-dictated text, returns professional field service language
router.post('/clean-notes', async (req, res) => {
  try {
    const { rawText } = req.body;
    if (!rawText?.trim()) {
      return res.status(400).json({ error: 'rawText is required' });
    }

    const client = getClient();
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: `You are a technical writer for a medical/laboratory equipment service organization that services flow cytometers and similar instruments.

Your task is to rewrite raw voice-dictated field service notes into professional work order documentation.

Rules:
- Preserve ALL technical details exactly: part numbers, serial numbers, measurements, error codes, laser lines, channel names, voltages, and all findings
- Correct grammar, punctuation, and improve clarity
- Use professional field service language appropriate for regulated medical/lab equipment records
- Write in past tense for completed actions ("Replaced the laser module"), present tense for ongoing status ("Unit is operational")
- Match the length of the original input — a short note stays short, a detailed note stays detailed
- Remove filler words, repetition, false starts, and verbal padding ("um", "so basically", "you know")
- Do NOT add sentences, context, or elaboration beyond what was said or clearly implied
- Do NOT pad with introductory or concluding statements
- Do NOT summarize away technical specifics
- Do NOT add information not present in the original
- Return ONLY the cleaned notes text with no preamble, explanation, or metadata`,
      messages: [
        {
          role: 'user',
          content: `Please clean up these raw voice-dictated field service notes:\n\n${rawText}`,
        },
      ],
    });

    res.json({ cleanedText: response.content[0].text.trim() });
  } catch (err) {
    console.error('clean-notes error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/claude/extract-serial
// Receives a base64 image and extracts product/serial number info
router.post('/extract-serial', async (req, res) => {
  try {
    const { imageBase64, mediaType } = req.body;
    if (!imageBase64) {
      return res.status(400).json({ error: 'imageBase64 is required' });
    }

    const client = getClient();
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 512,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType || 'image/jpeg',
                data: imageBase64,
              },
            },
            {
              type: 'text',
              text: `You are helping a field service engineer record product identification information from a label, nameplate, or barcode on lab/medical equipment.

Extract the following from the image if visible:
1. Serial number (look for: S/N, Serial No., Serial Number, SN)
2. Part number or model number (look for: P/N, Part No., Model, Model No., Cat No.)
3. Product name or description
4. Manufacturer name
5. Any other relevant identification (firmware version, DOM, etc.)

Respond in exactly this format:
Serial Number: [value or "Not clearly visible"]
Part Number: [value or "Not clearly visible"]
Product: [value or "Not clearly visible"]
Manufacturer: [value or "Not clearly visible"]
Other: [any other relevant info, or "None"]

If the image is blurry, not a product label, or you genuinely cannot make out any useful product identification information, respond with exactly:
CANNOT_EXTRACT: [brief reason, e.g. "Image too blurry to read label" or "No product label visible"]`,
            },
          ],
        },
      ],
    });

    const text = response.content[0].text.trim();

    if (text.startsWith('CANNOT_EXTRACT:')) {
      return res.json({
        success: false,
        message: text.replace('CANNOT_EXTRACT:', '').trim(),
      });
    }

    // Parse structured response into key/value pairs
    const extracted = {};
    for (const line of text.split('\n')) {
      const colonIdx = line.indexOf(':');
      if (colonIdx > -1) {
        const key = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        if (key && value && value !== 'Not clearly visible' && value !== 'None') {
          extracted[key] = value;
        }
      }
    }

    res.json({
      success: true,
      extracted,
      formattedText: text,
    });
  } catch (err) {
    console.error('extract-serial error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/claude/parse-timesheet
// Parses natural-language timesheet dictation into an array of structured entries.
// Handles multiple comma-separated entries in a single voice input.
router.post('/parse-timesheet', async (req, res) => {
  try {
    const { rawText, defaultDate } = req.body;
    if (!rawText?.trim()) {
      return res.status(400).json({ error: 'rawText is required' });
    }

    const fallbackDate = defaultDate || new Date().toISOString().split('T')[0];
    const today = new Date().toISOString().split('T')[0];
    const client = getClient();

    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 512,
      system: `You extract timesheet entries from natural-language spoken by a field service engineer.
The default date for entries is ${fallbackDate}. Today's date is ${today}.

The engineer may dictate one OR multiple entries in a single sentence, separated by commas.
Example input: "travel 10:30 to 12, onsite labor 12 to 2, travel 2 to 3:30"

Respond with ONLY a JSON array. Each element must have this exact shape:
{
  "date": "YYYY-MM-DD",
  "timeFrom": "HH:MM",
  "timeTo": "HH:MM",
  "type": "Travel|Onsite Labor|Depot Labor|Admin"
}

Rules for TYPE (match loosely, case-insensitive):
- "travel", "driving", "drive", "transit" → "Travel"
- "onsite", "on-site", "on site", "labor", "labour", "work" → "Onsite Labor"
- "depot", "bench", "shop", "workshop" → "Depot Labor"
- "admin", "administration", "paperwork", "report", "email" → "Admin"
- If unclear, default to "Onsite Labor"

Rules for TIME:
- Convert all times to 24-hour HH:MM format
- "12" alone means 12:00 (noon)
- "12:30" means 12:30
- "2" or "2pm" means 14:00
- "2:30" or "2:30pm" means 14:30
- "10" or "10am" means 10:00
- "10:30" means 10:30
- Bare numbers under 8 are assumed PM (e.g. "2 to 5" → 14:00 to 17:00)
- Bare numbers 8 and above are assumed AM (e.g. "8 to 12" → 08:00 to 12:00)
- If you cannot determine a time, use null

Rules for DATE:
- If the engineer mentions a date ("yesterday", "Monday", "March 3rd", etc.), resolve it relative to today (${today}) and apply it to ALL entries in this input
- If no date is mentioned, use the default date: ${fallbackDate}
- All entries in one voice input share the same date`,
      messages: [{ role: 'user', content: rawText }],
    });

    const jsonText = response.content[0].text.trim();
    const clean = jsonText.replace(/^```json?\n?/, '').replace(/\n?```$/, '');
    const entries = JSON.parse(clean);

    if (!Array.isArray(entries)) {
      throw new Error('Expected array from Claude');
    }

    res.json({ success: true, entries });
  } catch (err) {
    console.error('parse-timesheet error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/claude/extract-bill
// Extracts merchant, statement/billing date, and total amount from an
// internet/utility bill. Accepts either an image (base64) or PDF text
// (extracted server-side from a base64 PDF via pdf-parse).
router.post('/extract-bill', async (req, res) => {
  try {
    const { kind, base64, mediaType } = req.body;
    if (!base64) return res.status(400).json({ error: 'base64 required' });
    if (kind !== 'image' && kind !== 'pdf') {
      return res.status(400).json({ error: 'kind must be "image" or "pdf"' });
    }

    const client = getClient();
    const today = new Date().toISOString().split('T')[0];

    const promptText = `Extract billing details from this bill statement. Return ONLY a single line of JSON with this exact shape:
{"merchant": "...", "date": "YYYY-MM-DD", "amount": 79.99}

Rules:
- merchant: the company that issued the bill (e.g. "Spectrum", "AT&T", "Cox", "Xfinity"). Use the brand name, not the legal entity.
- date: prefer the statement date or billing-period end date. If only a due date is visible, use that and add "due_date": true to the JSON. Always YYYY-MM-DD.
- amount: the total amount due as a number (no currency symbol). If multiple totals exist, pick "total amount due" or "balance due". Today is ${today} for context.
- If you cannot extract a field with confidence, set it to null.
- Output ONLY the JSON object, no preamble, no code fences.`;

    let userContent;
    if (kind === 'image') {
      userContent = [
        {
          type: 'image',
          source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: base64 },
        },
        { type: 'text', text: promptText },
      ];
    } else {
      const pdfParse = require('pdf-parse');
      const buffer = Buffer.from(base64, 'base64');
      const parsed = await pdfParse(buffer);
      const text = (parsed.text || '').trim();
      if (!text) {
        return res.json({ success: false, message: 'PDF contains no extractable text — try uploading an image instead.' });
      }
      userContent = [
        { type: 'text', text: `${promptText}\n\nBill statement text:\n${text.slice(0, 8000)}` },
      ];
    }

    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 256,
      messages: [{ role: 'user', content: userContent }],
    });

    const raw = response.content[0].text.trim();
    const clean = raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '');
    let parsed;
    try {
      parsed = JSON.parse(clean);
    } catch (e) {
      return res.json({ success: false, message: 'Could not parse extraction. Raw: ' + raw.slice(0, 200) });
    }

    res.json({
      success: true,
      extracted: {
        merchant: parsed.merchant || null,
        date: parsed.date || null,
        amount: typeof parsed.amount === 'number' ? parsed.amount : null,
        dueDate: !!parsed.due_date,
      },
    });
  } catch (err) {
    console.error('extract-bill error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
