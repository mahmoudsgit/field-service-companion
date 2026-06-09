# Parts Orders — Full Reference

> Extension of CLAUDE.md §8d. Queries Salesforce ProductRequest records owned by the current user, with related line items and shipments. Screen: `PartsOrdersScreen.jsx`; backend: `routes/partsorders.js`.

**Data Sources:**
- `ProductRequest` — filtered by `OwnerId`, provides PR number, status, created date
- `ProductRequestLineItem` — child of ProductRequest, joined with `Product2` for part name (`Product2.Name`) and part number (`Product2.ProductCode` / `Product_Code__c`)
- `Shipment` — linked via `Product_Request__c` lookup, provides tracking number, provider, shipment number, ship-to address

**Display:**
- PR number, TO number (`Netsuite_Transfer_Order_Number__c`), status, created date
- Line items: part name, part number, quantity, status
- Shipments: tracking number (copyable + tappable FedEx link), provider, shipment number, ship-to address
- Tracking numbers open FedEx tracking page: `https://www.fedex.com/fedextrack/?trknbr=XXX`
- Color-coded status badges based on Salesforce Shipment status
- Expandable cards with delivery address, parts detail, shipments detail, contact info

**Filtering & Search:**
- Filter pills for PR status (Draft, Submitted, Received, Pending Approval)
- Filter pills for tracking status
- Search across parts, tracking numbers, descriptions
