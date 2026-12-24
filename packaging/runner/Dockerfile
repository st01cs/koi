# Build with a matching Linux package directory as the context.
FROM debian:bookworm-slim
COPY --chmod=0755 koi-runner /usr/local/bin/koi-runner
ENV HOME=/home/runner KOI_RUNNER_HOME=/home/runner/state
RUN mkdir -p /home/runner/state && chmod 0700 /home/runner/state && chown -R 10001:10001 /home/runner
USER 10001:10001
VOLUME /home/runner/state
ENTRYPOINT ["/usr/local/bin/koi-runner"]
CMD ["run"]
