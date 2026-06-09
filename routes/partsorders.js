const express = require('express');
const router = express.Router();
const { sfRequest, getUserId } = require('./sf-helpers');

router.use((req, res, next) => {
  console.log(`[Parts Orders] ${req.method} /api/parts-orders${req.path}`);
  next();
});

// GET /api/parts-orders/list — fetch user's ProductRequests with line items and shipments
router.get('/list', async (req, res) => {
  try {
    const userId = await getUserId();

    // 1. Get user's ProductRequests
    const prQuery = `
      SELECT Id, ProductRequestNumber, Status, ShipToStreet, ShipToCity, ShipToState,
             ShipToPostalCode, ShipToCountry, Description, CreatedDate, NeedByDate,
             WorkOrderId, Netsuite_Transfer_Order_Number__c,
             Shipping_Contact__c, Shipping_Contact_Phone__c
      FROM ProductRequest
      WHERE OwnerId = '${userId}'
      ORDER BY CreatedDate DESC
      LIMIT 100
    `.replace(/\s+/g, ' ').trim();

    const prResult = await sfRequest('GET', `/query?q=${encodeURIComponent(prQuery)}`);
    const productRequests = prResult.records || [];

    if (productRequests.length === 0) {
      return res.json({ orders: [] });
    }

    const prIds = productRequests.map(pr => `'${pr.Id}'`).join(',');

    // 2. Get line items with product info
    const lineQuery = `
      SELECT Id, ParentId, Product2.Name, Product2.ProductCode, Product_Code__c,
             QuantityRequested, Status, Description, Expected_Ship_Date__c,
             Expected_Receive_Date__c
      FROM ProductRequestLineItem
      WHERE ParentId IN (${prIds})
    `.replace(/\s+/g, ' ').trim();

    // 3. Get shipments linked to these product requests
    const shipQuery = `
      SELECT Id, ShipmentNumber, TrackingNumber, TrackingUrl, Provider, Status,
             ExpectedDeliveryDate, ActualDeliveryDate, ShipToStreet, ShipToCity,
             ShipToState, ShipToPostalCode, ShipToName, Product_Request__c
      FROM Shipment
      WHERE Product_Request__c IN (${prIds})
      ORDER BY CreatedDate DESC
    `.replace(/\s+/g, ' ').trim();

    // Run both queries in parallel
    const [lineResult, shipResult] = await Promise.all([
      sfRequest('GET', `/query?q=${encodeURIComponent(lineQuery)}`),
      sfRequest('GET', `/query?q=${encodeURIComponent(shipQuery)}`).catch(() => ({ records: [] })),
    ]);

    const lineItems = lineResult.records || [];
    const shipments = shipResult.records || [];

    // Group line items by ParentId
    const linesByPR = {};
    for (const li of lineItems) {
      if (!linesByPR[li.ParentId]) linesByPR[li.ParentId] = [];
      linesByPR[li.ParentId].push({
        id: li.Id,
        productName: li.Product2?.Name || '',
        productCode: li.Product2?.ProductCode || li.Product_Code__c || '',
        quantityRequested: li.QuantityRequested,
        status: li.Status,
        description: li.Description,
        expectedShipDate: li.Expected_Ship_Date__c,
        expectedReceiveDate: li.Expected_Receive_Date__c,
      });
    }

    // Group shipments by Product_Request__c
    const shipsByPR = {};
    for (const s of shipments) {
      const prId = s.Product_Request__c;
      if (!prId) continue;
      if (!shipsByPR[prId]) shipsByPR[prId] = [];
      shipsByPR[prId].push({
        id: s.Id,
        shipmentNumber: s.ShipmentNumber,
        trackingNumber: s.TrackingNumber,
        trackingUrl: s.TrackingUrl,
        provider: s.Provider,
        status: s.Status,
        expectedDeliveryDate: s.ExpectedDeliveryDate,
        actualDeliveryDate: s.ActualDeliveryDate,
        shipToName: s.ShipToName,
        shipToAddress: [s.ShipToStreet, s.ShipToCity, s.ShipToState, s.ShipToPostalCode]
          .filter(Boolean).join(', '),
      });
    }

    // Assemble response
    const orders = productRequests.map(pr => ({
      id: pr.Id,
      number: pr.ProductRequestNumber,
      status: pr.Status,
      description: pr.Description,
      createdDate: pr.CreatedDate,
      needByDate: pr.NeedByDate,
      toNumber: pr.Netsuite_Transfer_Order_Number__c,
      shippingContact: pr.Shipping_Contact__c,
      shippingContactPhone: pr.Shipping_Contact_Phone__c,
      shipToAddress: [pr.ShipToStreet, pr.ShipToCity, pr.ShipToState, pr.ShipToPostalCode]
        .filter(Boolean).join(', '),
      lineItems: linesByPR[pr.Id] || [],
      shipments: shipsByPR[pr.Id] || [],
    }));

    res.json({ orders });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[Parts Orders] List error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

module.exports = router;
