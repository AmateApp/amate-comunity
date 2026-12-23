export const THEME_STORAGE_KEY = "amate-theme";

// Runs before first paint (see app/layout.tsx) so a saved theme never flashes the wrong colors.
export const themeInitScript = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;
