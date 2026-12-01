import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// In development Vite forwards /api to Spring Boot. In Docker, Nginx handles the same proxy.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8080' } },
})
