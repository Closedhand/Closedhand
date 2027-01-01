# Every input is fixed: the base images by digest, Node copied from the
# official image rather than a setup script piped to a shell, the Python
# packages at one version each and checked by hash (requirements.txt), and
# the agent's packages from its lockfile. Moving one on is a change here.
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS node
FROM python:3.12.16-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

# Node.js 22 LTS: the official build and npm, from the image above.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node --version && npm --version

# gosu (for entrypoint user switching) + tini (reaps the processes a crashed
# browser leaves behind) + iptables and iproute2, which set the sandbox
# computer's way out (egress.sh)
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl ca-certificates gosu tini iptables iproute2 && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Pre-install Python packages (including Playwright, data science, and
# utilities): the ones named in requirements.in, and what they need, each at
# one version and checked by hash, as built wheels for both architectures.
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --require-hashes --only-binary :all: -r /tmp/requirements.txt \
 && rm /tmp/requirements.txt

# Browser (user-facing + automation target via CDP). Stock Google Chrome on
# amd64 (Chrome for Testing showed a permanent "automated testing only"
# banner); Google ships no arm64 Linux Chrome, so other arches get Debian's
# Chromium. chromium-launcher picks whichever binary exists.
RUN apt-get update && apt-get install -y --no-install-recommends wget gnupg && \
    if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
      wget -qO- https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor > /usr/share/keyrings/google-chrome.gpg && \
      echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list && \
      apt-get update && apt-get install -y --no-install-recommends google-chrome-stable; \
    else \
      apt-get install -y --no-install-recommends chromium; \
    fi && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Minimal display stack: TigerVNC's Xvnc (the display, sharing itself) +
# openbox (lightweight WM for browser window). xrandr gives a phone watching a
# phone-shaped screen (agent /desktop/shape).
# websockify only relays the screen; the viewer is the dashboard's own copy
# (webapp/public/novnc), so Debian's noVNC pages, with their password
# sign-in code, are not installed.
# x11-utils is xdpyinfo, how agent/screen-watch.js asks the display to answer.
# Noto covers the scripts of the web (Japanese, Chinese and Korean, Arabic,
# Hebrew, Thai, Indic and the rest) and emoji: without them a Japanese page
# showed its Latin letters and nothing else.
# Debian's Chromium (arm64) brings it, Google Chrome (amd64) does not, and
# without it the display was taken for dead and restarted every 90 seconds.
RUN apt-get update && apt-get install -y --no-install-recommends \
    tigervnc-standalone-server x11-xserver-utils python3-websockify x11-utils \
    openbox \
    xdotool scrot fonts-liberation dbus-x11 procps \
    fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# LibreOffice turns office files of every kind into one another and into PDFs
# (lib/documents-convert.py), without its windows. Carlito and Caladea are the
# same widths as Calibri and Cambria, so a Word file's lines break where they
# did; the URW fonts are Palatino's, Bookman's and Century Schoolbook's twins,
# and the rest are free ones many documents are set in. (Not tried here, where
# the arm64 half is built by an emulator: desktop/workspace/build-runtime.sh
# tries it before a release.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui libreoffice-draw-nogui \
    fonts-crosextra-carlito fonts-crosextra-caladea fonts-urw-base35 \
    fonts-open-sans fonts-roboto-unhinted fonts-lato fonts-inter fonts-montserrat \
    fonts-adobe-sourcesans3 fonts-ebgaramond fonts-comic-neue \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# Copy gateway + browser Python helpers to importable path
COPY agent/gateway_client.py /usr/local/lib/python3.12/gateway_client.py
COPY agent/browser_helper.py /usr/local/lib/python3.12/browser_helper.py

# Openbox config (auto-maximize, no decorations)
COPY openbox-config/rc.xml /etc/xdg/openbox/rc.xml

# Google is the starting search engine, and so the new tab page, in either
# browser: Debian's Chromium (arm64) otherwise starts on DuckDuckGo.
# Recommended, not enforced, so a person can still choose another.
COPY chrome-policies.json /etc/opt/chrome/policies/recommended/closedhand.json
COPY chrome-policies.json /etc/chromium/policies/recommended/closedhand.json
# Enforced: a browser for what Closedhand does in it. Signing in to Google
# brings everything that lets it do more (passwords, saved cards and
# addresses, bookmarks), never what it has no use for: the person's other
# extensions (they run on every page Closedhand opens, and opened their own
# sign-in tabs; one added here by hand, a password manager say, still works),
# history and open tabs (Closedhand's browsing stays out of the person's
# Google account), themes or settings. No usage reports or spell-check sent
# to Google.
COPY chrome-policies-managed.json /etc/opt/chrome/policies/managed/closedhand.json
COPY chrome-policies-managed.json /etc/chromium/policies/managed/closedhand.json

# Chromium launcher
COPY chromium-launcher.sh /usr/local/bin/chromium-launcher
RUN chmod +x /usr/local/bin/chromium-launcher

# Create non-root user
RUN useradd -m -u 1000 -s /bin/bash sandbox && \
    mkdir -p /workspace && chown sandbox:sandbox /workspace

# Matplotlib: use non-interactive backend, writable config dir
ENV MPLBACKEND=Agg
ENV MPLCONFIGDIR=/tmp/matplotlib
ENV DISPLAY=:99

# Install agent
WORKDIR /app
COPY agent/package.json agent/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && rm -rf /root/.npm
COPY agent/ .

# Entrypoint sets the way out, fixes volume permissions, then drops to the
# sandbox user
COPY egress.sh /usr/local/sbin/closedhand-egress
COPY entrypoint.sh /entrypoint.sh
RUN chmod 755 /usr/local/sbin/closedhand-egress && chmod +x /entrypoint.sh

# The agent's API, and the screen through it (/desktop/vnc).
EXPOSE 8080
WORKDIR /workspace

ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "/app/server.js"]
