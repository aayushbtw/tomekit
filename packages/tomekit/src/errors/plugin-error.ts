import { TomekitError } from "./tomekit-error";

/** The base of errors about how the Vite plugin or `cached()` is set up, eg `tomekit/content` imported without the plugin. */
class PluginError extends TomekitError {
  override name = "PluginError";
}

export { PluginError };
