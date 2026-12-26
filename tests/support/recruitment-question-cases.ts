/**
 * Shared cases for the custom question safeguards (P0-E9-4A.3-R1): the unit
 * suite checks the TypeScript mirror and the integration suite checks
 * internal.recruitment_prohibited_request against the same list (parity).
 */
export const PROHIBITED_CASES: readonly [string, string][] = [
  ["What is your bank account number?", "bank_details"],
  ["Checking account for direct deposit", "bank_details"],
  ["Your routing number", "bank_details"],
  ["Sort code and account number", "bank_details"],
  ["IBAN for payroll", "bank_details"],
  ["Credit card number for the background check fee", "payment_card"],
  ["Debit card details", "payment_card"],
  ["The CVV on the back of your card", "payment_card"],
  ["Choose a password", "password"],
  ["Your email passcode", "password"],
  ["Social Security Number", "social_security_number"],
  ["Last four digits of your SSN", "social_security_number"],
  ["Social insurance number (Canada)", "social_security_number"],
  ["National Insurance number", "national_insurance_number"],
  ["NI number", "national_insurance_number"],
  ["Passport number and expiry", "passport_number"],
  ["Upload a scan of your passport photo page", "passport_number"],
  ["Driver's license number", "government_id_number"],
  ["Driving licence no", "government_id_number"],
  ["Taxpayer ID", "government_id_number"],
  ["Your ITIN", "government_id_number"],
  ["Alien registration number", "government_id_number"],
];

export const ALLOWED_CASES: readonly string[] = [
  "Can you work nights on a med-surg unit?",
  "Are you comfortable with blood draws and passing nasogastric tubes?",
  "Experience with the blood bank or card-based medication systems?",
  "Do you hold a current BLS card?",
  "What is your NMC PIN?",
  "RN license number and issuing state",
  "Are you available on bank holidays?",
  "Do you have a valid passport for travel assignments?",
  "Do you hold a valid driver's license and a car?",
  "Describe your experience with cardiac arrest response",
  "Which itinerary suits you for travel contracts?",
  "Have you used Epic or Cerner?",
  "Willing to float between units?",
];
