// Default note templates for common Acme service work types.
// Inserted via the Templates dropdown on the Notes tab.

export const NOTE_TEMPLATES = [
  {
    id: 'installation',
    label: 'Installation',
    instrumentPlaceholder: 'XF1085',
    body: `Completed the installation of {{INSTRUMENT}} by completing the following tests:
SOFTWARE POWER ON/OFF
Power On: PASS
Power Off: PASS
Schedule Power On: PASS

FLUIDICS
Sheath (enter type in comments): PASS
Flow Rate: PASS
Flowmeter QC: PASS
Carryover: PASS
SIT Sensor: PASS

OPTICAL PERFORMANCE
Laser Power: PASS
Laser Delay: PASS
Area Scaling: PASS
SSC APD Calibration: PASS
Fluorescence APD Calibration: PASS
rCV Specification (FR = Low): PASS
rCV Specification (FR = High): PASS
Noise Test: PASS
FSC Alignment Test: PASS
Harmonization Test: PASS

LOADER (AMS/ASL) OPTION: Installed
96-well Plate Calibration: PASS
Tube Rack Calibration (ASL): PASS

SMALL PARTICLE (ESP) OPTION: Installed
Acme EV Settings saved/enabled: YES
70 nm bead test: PASS`,
  },
  {
    id: 'pmi',
    label: 'PMI',
    instrumentPlaceholder: '',
    body: `Swapped all consumables:
Sheath filter, sheath filter disk, waste cap filter, sheath cap filter, waste pinch valve, sample line, o-rings.

Completed the PMI by completing the following tests:
SOFTWARE POWER ON/OFF
Power On: PASS
Power Off: PASS

FLUIDICS
Sheath (enter type in comments): PASS
Flow Rate: PASS
Flowmeter QC: PASS
Carryover: PASS
SIT Sensor: PASS

OPTICAL PERFORMANCE
Laser Power: PASS
Laser Delay: PASS
Area Scaling: PASS
rCV Specification (FR = Low): PASS
rCV Specification (FR = High): PASS
Noise Test: PASS
FSC Alignment Test: PASS

LOADER (AMS/ASL) OPTION: Installed
96-well Plate Calibration: PASS
Tube Rack Calibration (ASL): PASS

SMALL PARTICLE (ESP) OPTION: Installed
Acme EV Settings saved/enabled: YES
70 nm bead test: PASS`,
  },
];

export function renderTemplate(template, { instrumentSerial } = {}) {
  if (!template) return '';
  const sn = (instrumentSerial || template.instrumentPlaceholder || '').trim();
  return template.body.replace(/\{\{INSTRUMENT\}\}/g, sn || 'XF____');
}
