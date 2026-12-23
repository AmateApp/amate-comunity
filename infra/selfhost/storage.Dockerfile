FROM dxflrs/garage:v2.2.0 AS garage
FROM alpine:3.23
COPY --from=garage /garage /garage
COPY licenses/garage/ /usr/share/licenses/garage/
COPY garage-init.sh /garage-init.sh
ENTRYPOINT ["/bin/sh","/garage-init.sh"]
