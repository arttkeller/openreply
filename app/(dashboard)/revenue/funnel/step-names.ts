/** What each step is, and what it counts. */
export const STEP_NAMES = {
  SITE: { name: "Site", unit: "Arrivals" },
  SIGNUP: { name: "Form", unit: "Signups" },
  MEETING: { name: "Calendar", unit: "Meetings" },
  PAYMENT: { name: "Payment", unit: "Customers" },
} as const;
