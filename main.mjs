// The host entry of the plugin. Besides the gateway hooks (notify.hooks.mjs)
// it starts the loopback service behind the plugin's troubleshooting log page.
// Only the default function is exported: magpie's host calls every function
// export of this file as a plugin function, which would also call helpers like
// stopLogServer right after startup.
import { startLogServer } from "./service.mjs"

export default async function plugin(_input, options) {
  startLogServer(options || {})
  return {}
}
