# RMA/Decon Form Generation — Field Mappings

> Extension of CLAUDE.md §8b. Auto-generates filled PDF forms from Salesforce data for each Return Order. Backend: `routes/forms.js` (pdf-lib).

**Decontamination Form (FRM-00013):**

| Field | Source |
|---|---|
| RMA # | `RMA__c` from Return Order |
| TO # | Return Order number (if trunk stock) |
| Complaint # | Left blank |
| Instrument # | `Asset_Serial__c` from Work Order |
| Part # | `R_Product_Code__c` from Return Order Line Item |
| Company Name | Account name from Work Order |
| Contact Name | `Contact.Name` from Work Order |
| Email or Phone | `Contact.Email` from Work Order |
| Decontamination Date | Service date from TimeSheetEntry |
| Method | `70% ISOP` (hardcoded) |
| Time | `30min` (hardcoded) |
| Biosafety Level | `BSL-2` (hardcoded) |
| Biohazardous Material | `None` (hardcoded) |
| Radiation/Chemical Hazards | `No` (hardcoded) |
| Name | `Field Engineer` (hardcoded) |
| Signature & Date | Same as service date |

**RMA Form (FRM-00041):**

| Field | Source |
|---|---|
| CASE # | `Case.CaseNumber` from Work Order |
| RMA # / TO # | `RMA__c` or Return Order number |
| DATE OF SERVICE | From TimeSheetEntry |
| CUSTOMER NAME | Account name |
| PART NO. | `R_Product_Code__c` from line item |
| PART S/N | `Seriel__c` from line item |
| INSTRUMENT S/N | `Asset_Serial__c` from Work Order |
| REASON FOR RETURN | Matched from `ReasonForReturn` field, default: Used Defective |
| EVENT TYPE | Repair (hardcoded) |
| IS THIS COMPLAINT? | No (hardcoded) |
| DECONTAMINATED? | Yes (hardcoded) |
| RETURNED BY | `Field Engineer` (hardcoded) |
| RETURN REASON EXPLANATION | `Failure_Observed__c` from line item |

**Filenames:** `DECON_RMA.HQ1234_CompanyName_InstrumentSerial_PartNumber.pdf`
