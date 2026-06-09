const express = require('express');
const { sfRequest } = require('./sf-helpers');
const router = express.Router();

// Lazy-load pdf-lib to avoid slowing down server startup
let _pdfLib = null;
function getPdfLib() {
  if (!_pdfLib) _pdfLib = require('pdf-lib');
  return _pdfLib;
}

// Shared helper — fetch all form data for an RMA
async function getFormData(roId) {
  // 1. Return Order
  const roQuery = `SELECT Id, ReturnOrderNumber, RMA__c, Return_Type__c, Description, ` +
    `Account.Name, Work_Order__c, Work_Order__r.WorkOrderNumber, CreatedDate ` +
    `FROM ReturnOrder WHERE Id = '${roId.replace(/'/g, "\\'")}' LIMIT 1`;
  const roResult = await sfRequest('GET', `/query?q=${encodeURIComponent(roQuery)}`);
  if (!roResult.records || roResult.records.length === 0) throw new Error('Return Order not found');
  const ro = roResult.records[0];

  // 2. Line Items
  const roliQuery = `SELECT Id, Product2.Name, Product2.ProductCode, ` +
    `R_Product_Code__c, Seriel__c, Failure_Observed__c, ReasonForReturn ` +
    `FROM ReturnOrderLineItem WHERE ReturnOrderId = '${roId.replace(/'/g, "\\'")}' LIMIT 10`;
  const roliResult = await sfRequest('GET', `/query?q=${encodeURIComponent(roliQuery)}`);
  const lineItems = (roliResult.records || []).map(li => ({
    productName: li.Product2?.Name || '',
    productCode: li.Product2?.ProductCode || li.R_Product_Code__c || '',
    partSerial: li.Seriel__c || '',
    failureObserved: li.Failure_Observed__c || '',
    reasonForReturn: li.ReasonForReturn || '',
  }));

  // 3. Work Order
  let workOrder = {};
  if (ro.Work_Order__c) {
    const woQuery = `SELECT Id, WorkOrderNumber, CaseId, Case.CaseNumber, ` +
      `ContactId, Contact.Name, Contact.Email, ` +
      `Asset_Serial__c, Complaint__c, Account.Name ` +
      `FROM WorkOrder WHERE Id = '${ro.Work_Order__c.replace(/'/g, "\\'")}' LIMIT 1`;
    const woResult = await sfRequest('GET', `/query?q=${encodeURIComponent(woQuery)}`);
    if (woResult.records && woResult.records.length > 0) {
      const wo = woResult.records[0];
      workOrder = {
        id: wo.Id,
        number: wo.WorkOrderNumber || '',
        caseNumber: wo.Case?.CaseNumber || '',
        contactName: wo.Contact?.Name || '',
        contactEmail: wo.Contact?.Email || '',
        assetSerial: wo.Asset_Serial__c || '',
        complaint: wo.Complaint__c || '',
        accountName: wo.Account?.Name || '',
      };
    }

    // 4. Service date from timesheet
    const tsQuery = `SELECT StartTime FROM TimeSheetEntry ` +
      `WHERE WorkOrderId = '${ro.Work_Order__c.replace(/'/g, "\\'")}' ` +
      `ORDER BY StartTime DESC LIMIT 1`;
    try {
      const tsResult = await sfRequest('GET', `/query?q=${encodeURIComponent(tsQuery)}`);
      if (tsResult.records && tsResult.records.length > 0) {
        workOrder.serviceDate = tsResult.records[0].StartTime?.split('T')[0] || '';
      }
    } catch (e) { /* ignore */ }
  }

  const isTrunkStock = (ro.Return_Type__c || '').toLowerCase().includes('trunk');
  return {
    rmaNumber: ro.RMA__c || '',
    returnOrderNumber: ro.ReturnOrderNumber || '',
    returnType: ro.Return_Type__c || '',
    isTrunkStock,
    toNumber: isTrunkStock ? (ro.ReturnOrderNumber || '') : '',
    accountName: ro.Account?.Name || workOrder.accountName || '',
    workOrderNumber: ro.Work_Order__r?.WorkOrderNumber || '',
    lineItems,
    workOrder,
  };
}

function fmtDate(isoDate) {
  if (!isoDate) return '';
  const d = new Date(isoDate + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
}

// ============ Decontamination Form PDF ============

async function generateDeconPDF(data) {
  const { PDFDocument, rgb, StandardFonts } = getPdfLib();
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]); // Letter size
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontSize = 10;
  const smallFont = 8;
  const black = rgb(0, 0, 0);
  const gray = rgb(0.4, 0.4, 0.4);
  const lineColor = rgb(0.7, 0.7, 0.7);

  const li = data.lineItems[0] || {};
  const wo = data.workOrder;
  const serviceDate = fmtDate(wo.serviceDate || '');

  function drawText(text, x, y, options = {}) {
    page.drawText(String(text ?? ''), {
      x, y,
      size: options.size || fontSize,
      font: options.bold ? fontBold : font,
      color: options.color || black,
    });
  }

  function drawLine(x1, y1, x2, y2) {
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.5, color: lineColor });
  }

  function drawRect(x, y, w, h) {
    page.drawRectangle({ x, y, width: w, height: h, borderColor: black, borderWidth: 0.75, color: rgb(1, 1, 1) });
  }

  function drawCheck(x, y, checked) {
    page.drawRectangle({ x, y, width: 10, height: 10, borderColor: black, borderWidth: 0.75, color: rgb(1, 1, 1) });
    if (checked) {
      drawText('X', x + 2, y + 1.5, { size: 8, bold: true });
    }
  }

  // Header
  drawText('DECONTAMINATION FORM', 190, 750, { size: 16, bold: true });
  drawText('FRM-00013 Rev. B', 460, 755, { size: 8, color: gray });
  drawText('Effective Date: 07/28/2021', 460, 744, { size: 7, color: gray });
  drawText('Page 1 of 1', 460, 733, { size: 7, color: gray });

  drawText('Please complete the following form for each part being returned to', 50, 710, { size: 9 });
  drawText('Acme Biosciences to confirm that returned parts have been decontaminated:', 50, 698, { size: 9 });

  // Top table
  let y = 675;
  const lm = 50; // left margin
  const rw = 512; // row width
  const drh = 32; // decon row height
  const dHalf = rw / 2;
  const dThird1 = 170, dThird2 = 180, dThird3 = rw - dThird1 - dThird2;

  // Row 1: RMA # | TO # | Complaint #
  drawRect(lm, y - drh, rw, drh);
  drawText('RMA #', lm + 5, y - 10, { size: 7, bold: true });
  drawText(data.rmaNumber, lm + 5, y - 24, { size: 10 });
  drawLine(lm + dThird1, y, lm + dThird1, y - drh);
  drawText('TO #', lm + dThird1 + 5, y - 10, { size: 7, bold: true });
  drawText(data.toNumber, lm + dThird1 + 5, y - 24, { size: 10 });
  drawLine(lm + dThird1 + dThird2, y, lm + dThird1 + dThird2, y - drh);
  drawText('Complaint #', lm + dThird1 + dThird2 + 5, y - 10, { size: 7, bold: true });
  drawText('', lm + dThird1 + dThird2 + 5, y - 24, { size: 10 });

  // Row 2: Instrument# | Part#
  y -= drh;
  drawRect(lm, y - drh, rw, drh);
  drawText('Instrument#', lm + 5, y - 10, { size: 7, bold: true });
  drawText(wo.assetSerial || '', lm + 5, y - 24, { size: 10 });
  drawLine(lm + dHalf, y, lm + dHalf, y - drh);
  drawText('Part#', lm + dHalf + 5, y - 10, { size: 7, bold: true });
  drawText(li.productCode || '', lm + dHalf + 5, y - 24, { size: 10 });

  // Row 3: Company Name | Contact Name
  y -= drh;
  drawRect(lm, y - drh, rw, drh);
  drawText('Company Name', lm + 5, y - 10, { size: 7, bold: true });
  drawText(data.accountName || '', lm + 5, y - 24, { size: 10 });
  drawLine(lm + dHalf, y, lm + dHalf, y - drh);
  drawText('Contact Name', lm + dHalf + 5, y - 10, { size: 7, bold: true });
  drawText(wo.contactName || '', lm + dHalf + 5, y - 24, { size: 10 });

  // Row 4: Department | Email or Phone
  y -= drh;
  drawRect(lm, y - drh, rw, drh);
  drawText('Department', lm + 5, y - 10, { size: 7, bold: true });
  drawLine(lm + dHalf, y, lm + dHalf, y - drh);
  drawText('Email or Phone', lm + dHalf + 5, y - 10, { size: 7, bold: true });
  drawText(wo.contactEmail || '', lm + dHalf + 5, y - 24, { size: 10 });

  // Biosafety Level
  y -= 40;
  drawText('Biosafety Level:', lm, y, { bold: true });
  y -= 18;
  const bslOptions = ['BSL-1', 'BSL-2', 'BSL-3', 'BSL-4', 'N/A'];
  const bslChecked = [false, true, false, false, false]; // BSL-2 default
  let bx = lm;
  bslOptions.forEach((opt, i) => {
    drawCheck(bx, y - 2, bslChecked[i]);
    drawText(opt, bx + 14, y, { size: 9 });
    bx += 90;
  });

  // Biohazardous Material
  y -= 30;
  drawText('Biohazardous Material Identification:', lm, y, { bold: true });
  y -= 18;
  const bioOptions = [
    ['Viruses – pathogenic', false], ['Viruses – non-pathogenic', false], ['Tissue', false],
    ['Spore-forming bacteria', false], ['Bacteria (non-spore-forming)', false], ['Fungi', false],
    ['Cells (specify):', false], ['Other (specify):', false], ['None', true],
  ];
  const bioPerRow = 3;
  for (let i = 0; i < bioOptions.length; i++) {
    const col = i % bioPerRow;
    const row = Math.floor(i / bioPerRow);
    const bxx = lm + col * 175;
    const byy = y - row * 18;
    drawCheck(bxx, byy - 2, bioOptions[i][1]);
    drawText(bioOptions[i][0], bxx + 14, byy, { size: 9 });
  }

  // Radiation Hazards
  y -= 75;
  drawText('Radiation Hazards:', lm, y, { bold: true });
  y -= 18;
  drawCheck(lm, y - 2, false);
  drawText('Yes (specify) ______', lm + 14, y, { size: 9 });
  drawText('If yes, specify cleaning method: ______', lm + 160, y, { size: 9 });
  drawCheck(lm + 400, y - 2, true);
  drawText('No', lm + 414, y, { size: 9 });

  // Chemical Hazards
  y -= 28;
  drawText('Chemical Hazards:', lm, y, { bold: true });
  y -= 18;
  drawCheck(lm, y - 2, false);
  drawText('Yes (specify) ______', lm + 14, y, { size: 9 });
  drawText('If yes, specify cleaning method: ______', lm + 160, y, { size: 9 });
  drawCheck(lm + 400, y - 2, true);
  drawText('No', lm + 414, y, { size: 9 });

  // Decontamination details box
  y -= 35;
  drawRect(lm, y - 22, rw, 24);
  const colW = rw / 3;
  drawText('Decontamination Date:', lm + 5, y - 5, { size: 8, bold: true });
  drawText(serviceDate, lm + 5, y - 16, { size: 9 });
  drawLine(lm + colW, y + 2, lm + colW, y - 22);
  drawText('Method of Decontamination:', lm + colW + 5, y - 5, { size: 8, bold: true });
  drawText('70% ISOP', lm + colW + 5, y - 16, { size: 9 });
  drawLine(lm + colW * 2, y + 2, lm + colW * 2, y - 22);
  drawText('Decontamination Time:', lm + colW * 2 + 5, y - 5, { size: 8, bold: true });
  drawText('30min', lm + colW * 2 + 5, y - 16, { size: 9 });

  // Additional Comments
  y -= 40;
  drawText('Additional Comments:', lm, y, { bold: true });
  y -= 5;
  drawRect(lm, y - 80, rw, 80);

  // Confirmation text
  y -= 95;
  drawText('I confirm that the item(s) listed above have been appropriately decontaminated against biohazardous', lm, y, { size: 8 });
  drawText('agent indicated above. Please contact the undersigned with questions pertaining to the', lm, y - 11, { size: 8 });
  drawText('decontamination process.', lm, y - 22, { size: 8 });

  // Name and Signature
  y -= 42;
  drawRect(lm, y - 22, 256, 24);
  drawText('Name:', lm + 5, y - 5, { size: 8, bold: true });
  drawText('Field Engineer', lm + 45, y - 15, { size: 11 });
  drawRect(lm + 256, y - 22, 256, 24);
  drawText('Signature & Date:', lm + 261, y - 5, { size: 8, bold: true });
  drawText(serviceDate, lm + 365, y - 15, { size: 11 });

  // Footer
  drawText('TMP-00019 Rev. A, Effective Date: 06/08/2021', 50, 30, { size: 7, color: gray });
  drawText('Confidential and Proprietary to Acme Biosciences, Inc.', 300, 30, { size: 7, color: gray });

  return pdf.save();
}

// ============ RMA Form PDF ============

async function generateRMAPDF(data) {
  const { PDFDocument, rgb, StandardFonts } = getPdfLib();
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const black = rgb(0, 0, 0);
  const gray = rgb(0.4, 0.4, 0.4);
  const lineColor = rgb(0.7, 0.7, 0.7);

  const li = data.lineItems[0] || {};
  const wo = data.workOrder;
  const serviceDate = fmtDate(wo.serviceDate || '');

  function drawText(text, x, y, options = {}) {
    page.drawText(String(text ?? ''), {
      x, y,
      size: options.size || 10,
      font: options.bold ? fontBold : font,
      color: options.color || black,
    });
  }

  function drawRect(x, y, w, h) {
    page.drawRectangle({ x, y, width: w, height: h, borderColor: black, borderWidth: 0.75, color: rgb(1, 1, 1) });
  }

  function drawLine(x1, y1, x2, y2) {
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.5, color: lineColor });
  }

  function drawCheck(x, y, checked) {
    page.drawRectangle({ x, y, width: 10, height: 10, borderColor: black, borderWidth: 0.75, color: rgb(1, 1, 1) });
    if (checked) {
      drawText('X', x + 2, y + 1.5, { size: 8, bold: true });
    }
  }

  const lm = 50;
  const rw = 512;

  const rh = 32; // row height — label on top, value below

  // Header
  drawText('RETURN TAG', 230, 755, { size: 14, bold: true });

  // Row: CASE # | RMA # / TO # | DATE OF SERVICE
  let y = 725;
  const c1w = 170, c2w = 180, c3w = rw - c1w - c2w;
  drawRect(lm, y - rh, rw, rh);
  drawText('CASE #', lm + 5, y - 10, { size: 7, bold: true });
  drawText(wo.caseNumber || '', lm + 5, y - 24, { size: 10 });
  drawLine(lm + c1w, y, lm + c1w, y - rh);
  drawText('RMA # / TO #', lm + c1w + 5, y - 10, { size: 7, bold: true });
  drawText(data.rmaNumber || data.toNumber || '', lm + c1w + 5, y - 24, { size: 10 });
  drawLine(lm + c1w + c2w, y, lm + c1w + c2w, y - rh);
  drawText('DATE OF SERVICE', lm + c1w + c2w + 5, y - 10, { size: 7, bold: true });
  drawText(serviceDate, lm + c1w + c2w + 5, y - 24, { size: 10 });

  // Row: CUSTOMER NAME
  y -= rh;
  drawRect(lm, y - rh, rw, rh);
  drawText('CUSTOMER NAME', lm + 5, y - 10, { size: 7, bold: true });
  drawText(data.accountName || '', lm + 5, y - 24, { size: 10 });

  // Row: PART NO. | PART REV.
  y -= rh;
  const halfW = rw / 2;
  drawRect(lm, y - rh, rw, rh);
  drawText('PART NO.', lm + 5, y - 10, { size: 7, bold: true });
  drawText(li.productCode || '', lm + 5, y - 24, { size: 10 });
  drawLine(lm + halfW, y, lm + halfW, y - rh);
  drawText('PART REV.', lm + halfW + 5, y - 10, { size: 7, bold: true });

  // Row: PART S/N | INSTRUMENT S/N
  y -= rh;
  drawRect(lm, y - rh, rw, rh);
  drawText('PART S/N', lm + 5, y - 10, { size: 7, bold: true });
  drawText(li.partSerial || '', lm + 5, y - 24, { size: 10 });
  drawLine(lm + halfW, y, lm + halfW, y - rh);
  drawText('INSTRUMENT S/N', lm + halfW + 5, y - 10, { size: 7, bold: true });
  drawText(wo.assetSerial || '', lm + halfW + 5, y - 24, { size: 10 });

  // REASON FOR RETURN
  y -= rh + 10;
  drawText('REASON FOR RETURN:', lm, y, { bold: true });
  y -= 18;
  const reasons = [
    ['M – USED GOOD', false],
    ['I – USED DEFECTIVE', true],
    ['N – UNUSED GOOD', false],
    ['O – UNUSED DEFECTIVE', false],
    ['F – DEAD ON ARRIVAL', false],
    ['TOOL FOR CALIBRATION', false],
  ];
  const sfReason = (li.reasonForReturn || '').toLowerCase();
  reasons.forEach(r => r[1] = false);
  if (sfReason.includes('dead') || sfReason.includes('doa')) reasons[4][1] = true;
  else if (sfReason.includes('unused') && sfReason.includes('defective')) reasons[3][1] = true;
  else if (sfReason.includes('unused')) reasons[2][1] = true;
  else if (sfReason.includes('good') && sfReason.includes('used')) reasons[0][1] = true;
  else if (sfReason.includes('calibr')) reasons[5][1] = true;
  else reasons[1][1] = true;

  for (let i = 0; i < reasons.length; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const rx = lm + col * 260;
    const ry = y - row * 20;
    drawCheck(rx, ry - 2, reasons[i][1]);
    drawText(reasons[i][0], rx + 14, ry, { size: 9 });
  }

  // TRUNK STOCK / DEMO RETURN
  y -= 72;
  drawText('TRUNK STOCK?', lm, y, { size: 9, bold: true });
  drawCheck(lm + 100, y - 2, data.isTrunkStock);
  drawText('YES [ Need TO# ]', lm + 114, y, { size: 9 });
  drawCheck(lm + 260, y - 2, !data.isTrunkStock);
  drawText('NO', lm + 274, y, { size: 9 });

  y -= 22;
  drawText('DEMO RETURN?', lm, y, { size: 9, bold: true });
  drawCheck(lm + 100, y - 2, false);
  drawText('YES [ No RMA# / TO# will be issued ]', lm + 114, y, { size: 9 });
  drawCheck(lm + 360, y - 2, true);
  drawText('NO', lm + 374, y, { size: 9 });

  // EVENT TYPE
  y -= 28;
  drawText('EVENT TYPE:', lm, y, { size: 9, bold: true });
  y -= 18;
  const events = [
    ['INSTALLATION', false],
    ['REPAIR', true],
    ['PMI', false],
    ['UPGRADE', false],
  ];
  let ex = lm;
  events.forEach(([label, checked]) => {
    drawCheck(ex, y - 2, checked);
    drawText(label, ex + 14, y, { size: 9 });
    ex += 130;
  });

  // IS THIS COMPLAINT?
  y -= 28;
  drawText('IS THIS COMPLAINT?', lm, y, { size: 9, bold: true });
  drawCheck(lm + 150, y - 2, false);
  drawText('YES', lm + 164, y, { size: 9 });
  drawCheck(lm + 220, y - 2, true);
  drawText('NO', lm + 234, y, { size: 9 });

  // DECONTAMINATED?
  y -= 22;
  drawText('PART/INSTRUMENT DECONTAMINATED?', lm, y, { size: 9, bold: true });
  drawCheck(lm + 240, y - 2, true);
  drawText('YES [Include copy of FRM-00013]', lm + 254, y, { size: 9 });
  drawCheck(lm + 460, y - 2, false);
  drawText('N/A', lm + 474, y, { size: 9 });

  // RETURNED BY
  y -= 28;
  drawText('RETURNED BY:', lm, y, { size: 9, bold: true });
  drawText('Field Engineer', lm + 100, y);

  // RETURN REASON EXPLANATION
  y -= 28;
  drawText('RETURN REASON EXPLANATION', lm, y, { bold: true });
  y -= 5;
  drawRect(lm, y - 80, rw, 80);
  const explanation = String(li.failureObserved || '');
  if (explanation) {
    const words = explanation.split(' ');
    const lines = [];
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (font.widthOfTextAtSize(test, 9) > rw - 20) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    lines.slice(0, 5).forEach((l, idx) => {
      drawText(l, lm + 5, y - 14 - (idx * 14), { size: 9 });
    });
  }

  // Footer
  drawText('FRM-00041 Rev. D   Effective Date: 01/27/2021', lm, 30, { size: 7, color: gray });

  return pdf.save();
}

// ============ Routes ============

function buildFilename(prefix, data) {
  const li = data.lineItems[0] || {};
  const parts = [prefix];
  if (data.rmaNumber) parts.push(data.rmaNumber);
  if (data.accountName) parts.push(data.accountName);
  if (data.workOrder.assetSerial) parts.push(data.workOrder.assetSerial);
  if (li.productCode) parts.push(li.productCode);
  return parts.join('_').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_') + '.pdf';
}

// GET /api/forms/:roId/decon — generate Decontamination Form PDF
router.get('/:roId/decon', async (req, res) => {
  try {
    const data = await getFormData(req.params.roId);
    const pdfBytes = await generateDeconPDF(data);
    const filename = buildFilename('DECON', data);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    console.error('[Forms] Decon PDF error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/forms/:roId/rma — generate RMA Form PDF
router.get('/:roId/rma', async (req, res) => {
  try {
    const data = await getFormData(req.params.roId);
    const pdfBytes = await generateRMAPDF(data);
    const filename = buildFilename('RMA', data);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    console.error('[Forms] RMA PDF error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/forms/:roId/both — generate both forms as a combined PDF
router.get('/:roId/both', async (req, res) => {
  try {
    const data = await getFormData(req.params.roId);
    const [deconBytes, rmaBytes] = await Promise.all([
      generateDeconPDF(data),
      generateRMAPDF(data),
    ]);

    // Merge into one PDF
    const { PDFDocument } = getPdfLib();
    const merged = await PDFDocument.create();
    const deconDoc = await PDFDocument.load(deconBytes);
    const rmaDoc = await PDFDocument.load(rmaBytes);
    const [deconPage] = await merged.copyPages(deconDoc, [0]);
    const [rmaPage] = await merged.copyPages(rmaDoc, [0]);
    merged.addPage(deconPage);
    merged.addPage(rmaPage);

    const mergedBytes = await merged.save();
    const filename = buildFilename('RMA_DECON', data);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(mergedBytes));
  } catch (err) {
    console.error('[Forms] Combined PDF error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/forms/bulk — generate forms for multiple RMAs in one merged PDF.
// Body: { roIds: [...], forms?: 'both' | 'decon' | 'rma' } (default 'both')
router.post('/bulk', express.json(), async (req, res) => {
  try {
    const { roIds, forms } = req.body;
    if (!roIds || !Array.isArray(roIds) || roIds.length === 0) {
      return res.status(400).json({ error: 'roIds array is required' });
    }
    const which = ['both', 'decon', 'rma'].includes(forms) ? forms : 'both';

    const { PDFDocument } = getPdfLib();
    const merged = await PDFDocument.create();

    async function addPdf(bytes) {
      const doc = await PDFDocument.load(bytes);
      const [page] = await merged.copyPages(doc, [0]);
      merged.addPage(page);
    }

    for (const roId of roIds) {
      try {
        const data = await getFormData(roId);
        if (which === 'decon' || which === 'both') await addPdf(await generateDeconPDF(data));
        if (which === 'rma' || which === 'both') await addPdf(await generateRMAPDF(data));
      } catch (err) {
        console.error(`[Forms] Skipping RO ${roId}:`, err.message);
      }
    }

    if (merged.getPageCount() === 0) {
      return res.status(500).json({ error: 'No forms could be generated' });
    }

    const mergedBytes = await merged.save();
    const prefix = which === 'decon' ? 'Decon_Forms_Bulk'
      : which === 'rma' ? 'RMA_Forms_Bulk'
      : 'RMA_Decon_Forms_Bulk';
    const filename = `${prefix}_${roIds.length}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(mergedBytes));
  } catch (err) {
    console.error('[Forms] Bulk PDF error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
