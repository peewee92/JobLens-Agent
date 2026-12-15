import "server-only";
import {isPrivateWorkspaceBuild} from "./workspace-path";

export function personalProduct() {
  return isPrivateWorkspaceBuild() || (process.env.JOBLENS_LOCAL_PRODUCT === "1" &&
    process.env.JOBLENS_PUBLIC_DEMO !== "1" && process.env.JOBLENS_DEMO !== "1");
}
