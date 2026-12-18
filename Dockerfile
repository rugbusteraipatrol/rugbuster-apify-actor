FROM apify/actor-node:20

COPY --chown=myuser:myuser package*.json ./
RUN npm install --omit=dev --omit=optional --no-audit --no-fund

COPY --chown=myuser:myuser src/ ./src/
CMD ["node", "src/main.js"]
