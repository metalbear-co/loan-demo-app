FROM golang:1.22-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY main.go ./
RUN go mod tidy
RUN CGO_ENABLED=0 go build -o /credit-check-service .

FROM alpine:3.20
COPY --from=build /credit-check-service /credit-check-service
EXPOSE 8080
ENTRYPOINT ["/credit-check-service"]
