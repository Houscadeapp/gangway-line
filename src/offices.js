// The agency offices this line may phone. The person who runs the line adds them, after
// the office agrees. A number that a caller or an agent gives is never used: a fake agent
// would give their own.
import { TEST_KEY, addTestAgency, agentByKey } from "./register.js";
import { licenceKey } from "./licence.js";

const PHONE = /^\+[1-9]\d{7,14}$/;

/**
 * Read the CHECK_OFFICES setting, such as "MUM-162077=+912212345678, TEST=+12025550199".
 *
 * :return: A Map from licence key to {phone, test}. TEST adds a pretend agency.
 */
export function officesFrom(setting) {
  const offices = new Map();
  for (const part of String(setting ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const [name, phone] = part.split("=").map((p) => p.trim());
    if (!PHONE.test(phone ?? "")) throw new Error("CHECK_OFFICES: write each phone number with + and the country code");
    const test = name.toUpperCase() === "TEST";
    if (test) addTestAgency();
    const key = test ? TEST_KEY : licenceKey(name);
    if (!key || !agentByKey(key)) throw new Error(`CHECK_OFFICES: ${name} is not a licence on the list`);
    offices.set(key, { phone, test });
  }
  return offices;
}
