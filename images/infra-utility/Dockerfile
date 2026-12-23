# syntax=docker/dockerfile:1.7
#
# Disposable generic utility image for caller-selected operations.
#
# It exists so that Komodo Periphery does not need Python, PyYAML or htpasswd installed.
# Everything is installed at BUILD time; nothing is ever installed when the image runs.
#
# Contents (and nothing else that is not part of the base image):
#   - Python 3.12 (standard library includes tomllib for TOML)
#   - PyYAML (pinned, hash-verified, see requirements.txt)
#   - Relocatable getfacl with its own musl loader and libraries
#   - htpasswd (apache2-utils, pinned) for bcrypt password hashing
#
# Reproducibility: the base image is pinned by digest, Python packages by version + hash, the
# Alpine package by exact version. Update them together after verification.
#
# The image is generic: it carries no repository code and no secrets. The calling script streams
# the files it needs into a tmpfs working directory when it starts a container.

# python:3.12-alpine (multi-arch index: linux/amd64 and linux/arm64)
ARG BASE_IMAGE=python:3.12-alpine@sha256:c5ba3deef00c7758561a0f03c26f44f10589263d40e732b8748e0d1f38f6dd89

FROM ${BASE_IMAGE} AS python-deps
COPY requirements.txt /tmp/requirements.txt
RUN python3 -m pip install \
        --no-cache-dir \
        --disable-pip-version-check \
        --root-user-action=ignore \
        --only-binary=:all: \
        --require-hashes \
        --target /opt/site-packages \
        -r /tmp/requirements.txt

# Export only the ACL reader and its runtime. No setters or compiler in the image.
FROM ${BASE_IMAGE} AS acl-tools
ARG ACL_VERSION=2.3.2-r1
RUN set -eu; \
    apk add --no-cache "acl=${ACL_VERSION}"; \
    mkdir /acl; \
    cp -L "$(command -v getfacl)" /acl/getfacl; \
    cp -L /lib/ld-musl-*.so.1 /acl/loader; \
    for lib in /lib/libacl.so.1 /usr/lib/libacl.so.1 /lib/libattr.so.1 /usr/lib/libattr.so.1; do \
        if [ -f "$lib" ]; then cp -L "$lib" /acl/; fi; \
    done; \
    test -f /acl/libacl.so.1; \
    chmod 0555 /acl /acl/*

FROM ${BASE_IMAGE}

ARG APACHE2_UTILS_VERSION=2.4.72-r0
ARG IMAGE_VERSION=0.0.0-dev
ARG VCS_REF=unknown
ARG VCS_SOURCE=unknown

LABEL org.opencontainers.image.title="infra-utility" \
      org.opencontainers.image.description="Disposable utility container: Python 3.12, PyYAML, htpasswd" \
      org.opencontainers.image.version="${IMAGE_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.source="${VCS_SOURCE}"

# apache2-utils provides htpasswd. The package manager cache is not kept. pip is removed afterwards
# so the final image cannot install anything either (the self-test checks this).
# Every command is required and fails the build (set -e). The only optional part is removing
# setuptools/wheel, which some base image versions do not ship; it runs only when they are present.
RUN set -eux; \
    apk add --no-cache "apache2-utils=${APACHE2_UTILS_VERSION}"; \
    for pkg in setuptools wheel; do \
      if python3 -m pip show "$pkg" >/dev/null 2>&1; then \
        python3 -m pip uninstall -y "$pkg"; \
      fi; \
    done; \
    python3 -m pip uninstall -y pip; \
    rm -rf /root/.cache /tmp/*; \
    adduser -D -H -u 65532 -s /sbin/nologin util

COPY --from=acl-tools /acl/ /opt/infra-acl/
COPY --from=python-deps /opt/site-packages/ /usr/local/lib/python3.12/site-packages/

# Never run as root; scripts additionally pass --user and a read-only root filesystem.
USER 65532:65532
WORKDIR /work
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONNOUSERSITE=1

CMD ["python3", "--version"]
