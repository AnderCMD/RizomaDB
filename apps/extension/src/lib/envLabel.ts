import { t } from "../i18n.js";
import { envName } from "./environments.js";

/** The environment as the user reads it: Dev, QA, Staging, Production (translated); a custom one keeps its name. */
export const envLabel = (id: string) => envName(id, t("Production"));
