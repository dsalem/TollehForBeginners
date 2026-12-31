"use client";

import { useEffect, useState } from "react";

export function useOfflineReady() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const workers = navigator.serviceWorker;
    const check = () => workers.controller?.postMessage("tolleh-offline-status");
    const receive = (event: MessageEvent) => {
      if (event.source === workers.controller && event.data?.type === "tolleh-offline-status") {
        setReady(event.data.ready === true);
      }
    };
    const register = () => {
      // An existing worker can serve the game even if the update check fails.
      check();
      void workers.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
    };
    workers.addEventListener("message", receive);
    workers.addEventListener("controllerchange", check);
    window.addEventListener("online", register);
    register();
    return () => {
      workers.removeEventListener("message", receive);
      workers.removeEventListener("controllerchange", check);
      window.removeEventListener("online", register);
    };
  }, []);

  return ready;
}
