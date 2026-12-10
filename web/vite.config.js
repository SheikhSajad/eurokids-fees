import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base "./" so the build works on GitHub Pages, Netlify, Vercel or any sub-folder
export default defineConfig({ plugins: [react()], base: "./" });
