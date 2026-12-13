/** Lab tests the hospital offers, with the units and reference ranges results are checked against. */
export interface LabTest { code: string; name: string; units: string[]; refLow: number; refHigh: number; min: number; max: number }

export const LAB_TESTS: Record<string, LabTest> = {
  LIPID: { code: 'LIPID', name: 'Lipid panel (LDL)', units: ['mg/dL'], refLow: 0, refHigh: 130, min: 0, max: 1000 },
  HBA1C: { code: 'HBA1C', name: 'HbA1c', units: ['%'], refLow: 4, refHigh: 6.4, min: 2, max: 20 },
  CBC: { code: 'CBC', name: 'Complete blood count (Hb)', units: ['g/dL'], refLow: 12, refHigh: 15.5, min: 1, max: 25 },
  TROP: { code: 'TROP', name: 'Troponin I', units: ['ng/L'], refLow: 0, refHigh: 14, min: 0, max: 50000 },
  TSH: { code: 'TSH', name: 'Thyroid stimulating hormone', units: ['mIU/L'], refLow: 0.4, refHigh: 4.0, min: 0, max: 100 },
  GLU: { code: 'GLU', name: 'Fasting glucose', units: ['mg/dL'], refLow: 70, refHigh: 99, min: 10, max: 1000 },
};

export function flagFor(test: LabTest, value: number) {
  if (value < test.refLow) return 'low';
  if (value > test.refHigh) return 'high';
  return 'normal';
}
