# What a chat's own computer has (sandbox/index.ts). `mise run agent:image` builds it at LangSmith, with the skills' scripts.
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd
# Ubuntu's archive as it was on this day, more than a week ago, so every version is fixed. There is no pip or npm: what
# the skills need is here, and a sandbox reaches nothing but the Carrel server. (The archive's signatures are checked;
# its certificate can't be before ca-certificates is there.)
ARG DAY=20261218T000000Z
RUN apt="apt-get -y --snapshot $DAY -o Acquire::https::Verify-Peer=false" \
 && $apt update \
 && $apt install --no-install-recommends ca-certificates curl unzip zip jq ffmpeg python3 python3-lxml pandoc \
      poppler-utils calibre epubcheck \
 && rm -rf /var/lib/apt/lists/*
# Ubuntu's own `epubcheck` is the program without what starts it. And everything here runs as root, where the browser
# engine that makes Calibre's PDFs refuses its own sandbox. The computer is one already.
RUN cd /usr/local/bin \
 && printf '#!/bin/sh\nexec java -jar /usr/share/java/epubcheck.jar "$@"\n' > epubcheck \
 && printf '#!/bin/sh\nexport QTWEBENGINE_DISABLE_SANDBOX=1\nexec /usr/bin/ebook-convert "$@"\n' > ebook-convert \
 && chmod +x epubcheck ebook-convert
COPY skills /opt/skills
RUN chmod -R a+rX /opt/skills && mkdir -p /workspace
WORKDIR /workspace
