FROM alpine:3.24
RUN apk add --no-cache whisper-server=1.9.3-r0
ADD --checksum=sha256:ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb --chmod=0444 https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin /opt/amate-whisper.bin
ADD --checksum=sha256:b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d --chmod=0444 https://raw.githubusercontent.com/openai/whisper/6e3be77e1a105e59086e3e21ff5f609fd6fa89a5/LICENSE /opt/WHISPER-LICENSE
USER 65534:65534
ENTRYPOINT ["whisper-server", "--model", "/opt/amate-whisper.bin", "--host", "0.0.0.0", "--port", "8080", "--threads", "2", "--no-gpu", "--no-timestamps"]
