FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go schema.sql ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /flowline .

FROM build AS verify
COPY verify.sh ./
RUN chmod +x verify.sh
ENTRYPOINT ["./verify.sh"]

FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY --from=build /flowline /usr/local/bin/flowline
USER 65532:65532
EXPOSE 8091
ENTRYPOINT ["flowline"]
CMD ["serve"]
