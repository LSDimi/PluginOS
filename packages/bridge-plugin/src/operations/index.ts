export { registerOperation, getOperation, listOperations, listCategories } from "./registry";
export type { OperationHandler, PluginOperationHandler } from "./registry";
export type { OperationContext } from "./context";
export { createOperationContext, MAX_RESULTS } from "./context";

// Import and register all operation modules
import "./lint";
import "./accessibility";
import "./components";
import "./cleanup";
import "./tokens";
import "./layout";
import "./write";
import "./colors";
import "./typography";
import "./content";
import "./export";
import "./validate";
import "./comments";
import "./reveal";
import "./checkpoint";
import "./journal-ops";
import "./screenshot";
import "./overview";
