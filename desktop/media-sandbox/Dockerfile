FROM debian:trixie-slim AS detector
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl
ARG YUNET=https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx
RUN curl -fsSL --retry 3 "$YUNET" -o /yunet.onnx \
    && echo '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4  /yunet.onnx' | sha256sum -c - \
    && curl -fsSL --retry 3 https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/face_detection_yunet/LICENSE -o /yunet.LICENSE

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg imagemagick python3 python3-pil python3-numpy python3-opencv fonts-dejavu-core espeak-ng \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -u 1000 -d /render -m render \
    && printf 'synthetic test fixture\n' > /clawcut-denied.txt \
    && chmod 0444 /clawcut-denied.txt
COPY --from=detector /yunet.* /usr/local/share/
ENV HOME=/sandbox TMPDIR=/sandbox OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
WORKDIR /render
USER render
RUN test -r /clawcut-denied.txt && python3 -c 'import PIL, numpy, cv2; cv2.FaceDetectorYN.create("/usr/local/share/yunet.onnx", "", (320, 320))' \
    && ffmpeg -version && ffprobe -version && convert -version && espeak-ng --version
# The OCI working directory must be a real directory. Landlock excludes it.
# Keep both scratch paths on Docker's memory-backed mount. The only writable
# regular file on the image is the bounded video input, never its parent.
USER root
RUN rmdir /tmp && ln -s /dev/shm /tmp && ln -s /dev/shm /sandbox \
    && install -m 0600 -o render /dev/null /clip.z
USER render
COPY render.py speech.py /usr/local/lib/
