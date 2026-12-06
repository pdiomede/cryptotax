"use client";

import { THEME_COLOR } from "@/lib/brand";

const STORAGE_KEY = "theme";

/** Keeps the browser UI color (meta theme-color) in step with the theme. */
function setThemeColor(dark: boolean) {
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? THEME_COLOR.dark : THEME_COLOR.light);
}

/** Sun/moon toggle. The app starts dark; the choice is remembered in localStorage. */
export function ThemeToggle() {
  const toggle = () => {
    const root = document.documentElement;
    const nextDark = !root.classList.contains("dark");
    root.classList.toggle("dark", nextDark);
    setThemeColor(nextDark);
    try {
      localStorage.setItem(STORAGE_KEY, nextDark ? "dark" : "light");
    } catch {
      // Storage blocked: the toggle still works for this visit.
    }
  };

  return (
    <button type="button" className="icon-btn has-tip" onClick={toggle} aria-label="Switch between light and dark mode">
      <span className="theme-icon" aria-hidden="true" />
      <span className="tooltip" aria-hidden="true">
        Switch between light and dark mode
      </span>
    </button>
  );
}

/**
 * Inline script for <head>: applies a saved light choice before first paint,
 * and the matching browser UI color once the meta tags are parsed.
 */
export const themeInitScript = `try{if(localStorage.getItem("${STORAGE_KEY}")==="light"){document.documentElement.classList.remove("dark");document.addEventListener("DOMContentLoaded",function(){var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content","${THEME_COLOR.light}")})}}catch(e){}`;
