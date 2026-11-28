import { create } from "zustand";
import { lightTheme, darkTheme, type Theme } from "@/lib/theme";

interface ThemeState {
  dark: boolean;
  t: Theme;
  /** Follow the system appearance (light or dark) and keep following it. */
  load: () => Promise<void>;
}

export const useThemeStore = create<ThemeState>((set) => ({
  dark: false,
  t: lightTheme,

  load: async () => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = (dark: boolean) => {
      set({ dark, t: dark ? darkTheme : lightTheme });
      document.documentElement.classList.toggle("dark", dark);
    };
    apply(query.matches);
    query.addEventListener("change", (e) => apply(e.matches));
  },
}));
