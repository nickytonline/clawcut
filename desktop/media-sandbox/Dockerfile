FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg imagemagick python3 python3-pil python3-numpy python3-opencv fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -u 1000 -d /sandbox -m render \
    && printf 'synthetic test fixture\n' > /clawcut-denied.txt \
    && chmod 0444 /clawcut-denied.txt
ENV HOME=/sandbox TMPDIR=/sandbox OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
WORKDIR /sandbox
USER render
RUN test -r /clawcut-denied.txt && python3 -c 'import PIL, numpy, cv2' \
    && ffmpeg -version && ffprobe -version && convert -version
COPY render.py /usr/local/lib/render.py
