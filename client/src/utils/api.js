// Base fetch wrapper
async function request(method, path, body = null) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body) opts.body = JSON.stringify(body);

  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));

  if (!res.ok) {
    const msg = data?.error || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

// ---- Salesforce ----

export const sf = {
  status: () => request('GET', '/api/salesforce/status'),

  lookupWorkOrder: (number) =>
    request('GET', `/api/salesforce/workorder/${encodeURIComponent(number)}`),

  updateWorkOrder: (id, payload) =>
    request('PATCH', `/api/salesforce/workorder/${id}/update`, payload),

  submitTimesheet: (payload) => request('POST', '/api/salesforce/timesheet', payload),

  myWorkOrders: () => request('GET', '/api/salesforce/my-workorders'),

  getSchema: () => request('GET', '/api/salesforce/schema'),

  getTimesheetEntries: (woId) =>
    request('GET', `/api/salesforce/workorder/${woId}/timesheet`),

  getNotes: (woId) =>
    request('GET', `/api/salesforce/workorder/${woId}/notes`),

  workOrderStatuses: (numbers) =>
    request('GET', `/api/salesforce/workorders/status?numbers=${encodeURIComponent(numbers.join(','))}`),

  affectedAreaOptions: () => request('GET', '/api/salesforce/affected-area-options'),

  getAffectedAreas: (woId) =>
    request('GET', `/api/salesforce/workorder/${woId}/affected-areas`),

  saveAffectedAreas: (woId, groups) =>
    request('PATCH', `/api/salesforce/workorder/${woId}/affected-areas`, { groups }),

  productItems: (fresh = false) =>
    request('GET', `/api/salesforce/product-items${fresh ? '?fresh=1' : ''}`),

  productConsumedOptions: () => request('GET', '/api/salesforce/product-consumed-options'),

  getProductsConsumed: (woId) =>
    request('GET', `/api/salesforce/workorder/${woId}/products-consumed`),

  createProductsConsumed: (woId, items) =>
    request('POST', `/api/salesforce/workorder/${woId}/products-consumed`, { items }),
};

// ---- Claude ----

export const claude = {
  status: () => request('GET', '/api/claude/status'),

  cleanNotes: (rawText) => request('POST', '/api/claude/clean-notes', { rawText }),

  extractSerial: (imageBase64, mediaType) =>
    request('POST', '/api/claude/extract-serial', { imageBase64, mediaType }),

  parseTimesheet: (rawText, defaultDate) =>
    request('POST', '/api/claude/parse-timesheet', { rawText, defaultDate }),
};

// ---- Jobs (server-side storage) ----

export const jobs = {
  getAll: () => request('GET', '/api/jobs'),

  saveDraft: (key, value) =>
    request('POST', '/api/jobs', { type: 'draft', key, value }),

  saveHistory: (key, value) =>
    request('POST', '/api/jobs', { type: 'history', key, value }),

  deleteDraft: (id) => request('DELETE', `/api/jobs/${encodeURIComponent(id)}?type=draft`),

  deleteHistory: (id) => request('DELETE', `/api/jobs/${encodeURIComponent(id)}?type=history`),

  clearHistory: () => request('DELETE', '/api/jobs/_all?type=all-history'),

  migrate: (drafts, history) =>
    request('POST', '/api/jobs/migrate', { drafts, history }),
};

// ---- Parts Orders ----

export const partsOrders = {
  list: () => request('GET', '/api/parts-orders/list'),
};

// ---- Visits ("I was here" tags) ----

export const visits = {
  getAll: () => request('GET', '/api/visits'),

  tag: (workOrderNumber, customer, date) =>
    request('POST', '/api/visits', { workOrderNumber, customer, date }),

  editDate: (workOrderNumber, oldDate, newDate) =>
    request('POST', '/api/visits', { workOrderNumber, oldDate, newDate }),

  removeDate: (workOrderNumber, date) =>
    request('DELETE', `/api/visits/${encodeURIComponent(workOrderNumber)}?date=${encodeURIComponent(date)}`),
};

// ---- Health ----

export const health = () => request('GET', '/api/health');

// ---- Image helpers ----

/**
 * Reads a File object and returns { base64, mediaType }.
 * Resizes to max 1200px on the longest side to keep payloads manageable.
 */
export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);

    img.onload = () => {
      const MAX = 1200;
      let { width, height } = img;
      if (width > MAX || height > MAX) {
        if (width > height) {
          height = Math.round((height * MAX) / width);
          width = MAX;
        } else {
          width = Math.round((width * MAX) / height);
          height = MAX;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      URL.revokeObjectURL(url);

      // Strip the data:image/jpeg;base64, prefix
      const base64 = dataUrl.split(',')[1];
      resolve({ base64, mediaType: 'image/jpeg' });
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image'));
    };

    img.src = url;
  });
}
