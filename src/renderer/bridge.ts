import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { DesktopAPI } from '../shared/types';

export const workbench: DesktopAPI = {
  call: (action) => invoke('workbench', { action }),
  subscribe(listener) {
    let active = true;
    const unlisten = listen('workbench-changed', () => {
      if (active) listener();
    });
    return () => {
      active = false;
      void unlisten.then((stop) => stop());
    };
  },
};
