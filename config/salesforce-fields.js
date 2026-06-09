/**
 * Salesforce Field Mapping Configuration
 * =======================================
 * Edit this file to match your Salesforce org before deploying.
 *
 * HOW TO FIND YOUR FIELD API NAMES:
 *   1. In Salesforce, go to Setup > Object Manager
 *   2. Find the object (e.g. "Work Order")
 *   3. Click "Fields & Relationships"
 *   4. The "Field Name" column is the API name to use here
 *
 * NAMING RULES:
 *   Standard fields:  use the name as-is              e.g. "Subject"
 *   Custom fields:    append "__c"                    e.g. "Affected_Area__c"
 *   Relationship:     use dot notation                e.g. "Account.Name"
 *
 * TIP: Run GET /api/salesforce/schema from the app's Setup screen to
 * see all available fields in your org automatically.
 */

module.exports = {
  // =========================================================================
  // WORK ORDER OBJECT
  // =========================================================================
  workOrder: {
    /**
     * Salesforce API name of the Work Order object.
     * Standard Field Service Lightning: 'WorkOrder'
     * Custom object example: 'Work_Order__c'
     */
    objectName: 'WorkOrder',

    /**
     * The field that holds the human-readable work order number.
     * This is what the engineer types in on the home screen.
     * Standard FSL: 'WorkOrderNumber'
     */
    numberField: 'WorkOrderNumber',

    /**
     * Fields shown on the confirmation screen after a work order lookup.
     * Format: { 'Friendly Label': 'SalesforceFieldApiName' }
     * Set a value to null to hide that row.
     * Relationship fields use dot notation: 'Account.Name'
     */
    displayFields: {
      Customer: 'Account.Name',
      Subject: 'Subject',
      Status: 'Status',
      Street: 'Street',
      City: 'City',
      Description: 'Description',
    },

    /**
     * Field to write the engineer's cleaned work notes/narrative into.
     * DO NOT use 'Description' — that is the customer-facing description field.
     * Run the server and check the terminal on startup to see all available fields,
     * then set this to the correct technician notes field (e.g. 'Work_Order_Notes__c').
     */
    notesField: 'Notes__c', // "Complaint Notes 1" textarea — confirmed from schema

    /**
     * Affected Area groups (cascading dependent picklists), confirmed from
     * a live schema describe 2026-06-06. Labels in Salesforce are
     * "Affected Area 1/2" but the API names are unsuffixed / "1"-suffixed.
     * Dependency chain: area → subIssue → detail (validFor matrix);
     * resolution is independent.
     */
    affectedAreaGroups: [
      { area: 'AffectedArea__c',  subIssue: 'Sub_Issue__c',  detail: 'Detail__c',  resolution: 'Resolution__c' },
      { area: 'AffectedArea1__c', subIssue: 'Sub_Issue1__c', detail: 'Detail1__c', resolution: 'Resolution1__c' },
    ],

  },

  // =========================================================================
  // PRODUCT CONSUMED — CHILD OBJECT (van-stock consumption)
  // =========================================================================
  /**
   * Field API names confirmed from a live ProductConsumed describe 2026-06-06.
   * binLocationName identifies Field Engineer's van stock — the product picker only
   * shows ProductItems at this Location, and consuming decrements its qty.
   */
  productConsumed: {
    objectName: 'ProductConsumed',
    binLocationName: 'Field Engineer Bin',
    workOrderField: 'WorkOrderId',
    productItemField: 'ProductItemId',
    quantityField: 'QuantityConsumed',
    consumptionTypeField: 'Consumption_Type__c',
    decontaminatedField: 'Decontaminated__c',
    rmaReturnReasonField: 'RMA_Return_Reason__c',
    serialField: 'Serial__c',
    failureObservedField: 'Failure_Observed__c',
  },

  // =========================================================================
  // WORK ORDER NOTES — CHILD OBJECT
  // =========================================================================
  /**
   * Work order notes are created as child records linked to the Work Order,
   * not as fields on the Work Order itself.
   *
   * Check the terminal on server startup to see all child relationships on the
   * Work Order object, then set objectName to the correct one.
   */
  workOrderNotes: {
    objectName: 'BtbWorkOrderNote__c',
    workOrderField: 'WorkOrder__c',
    contentField: 'Description__c',
    subjectField: null,
  },

  // =========================================================================
  // TIMESHEET / TIME ENTRY OBJECT
  // =========================================================================
  timesheet: {
    /**
     * Salesforce API name of the object used for timesheet entries.
     *
     * FSL standard options:
     *   'TimeSheetEntry'  — requires Time Sheets feature enabled in FSL
     *   'ServiceReportLine'
     *
     * Custom object example: 'Time_Entry__c'
     *
     * NOTE: If TimeSheetEntry is not available in your org, change this to
     * a custom object and update the field names below accordingly.
     */
    objectName: 'TimeSheetEntry',

    /**
     * Field that links the timesheet entry to the Work Order record.
     * This should be a lookup field to WorkOrder.
     * Example: 'WorkOrderId', 'Work_Order__c'
     */
    workOrderField: 'WorkOrderId',

    /**
     * Set to true if your start/end time fields are DateTime type (combined
     * date+time in one field). The app will combine the date + time inputs.
     * Set to false if your object has separate Date and Time fields.
     */
    dateIsDateTime: true,

    /**
     * Start time field. If dateIsDateTime is true, this is a DateTime field.
     * If false, this is a Time field and dateField below is used for the date.
     */
    startTimeField: 'StartTime',

    /**
     * End time field. Same rules as startTimeField above.
     */
    endTimeField: 'EndTime',

    /**
     * Only used when dateIsDateTime is false.
     * The separate Date field on the timesheet object.
     */
    dateField: null,

    /**
     * Field to store the entry type (Travel, Onsite Labor, etc.).
     * This should be a picklist field.
     * Set to null if your object does not have a type field.
     * Example: 'Type__c', 'Entry_Type__c'
     */
    typeField: 'Type', // Standard TimeSheetEntry field

    /**
     * Notes or description field on the timesheet entry object.
     * Set to null if not applicable.
     */
    notesField: null, // e.g. 'Description__c'

    /**
     * Subject or name field (some objects require a Name/Subject field).
     * Set to null if not applicable.
     */
    subjectField: null,

    /**
     * Maps the app's timesheet type labels to your Salesforce picklist values.
     * Keys MUST stay as-is. Change the values to match your org's picklist.
     */
    typeValues: {
      Travel: 'Travel',
      'Onsite Labor': 'Onsite_Labor',
      'Depot Labor': 'Depot_Labor',
      Admin: 'Admin',
    },
  },
};
