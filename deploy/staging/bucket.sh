#!/bin/sh
# Creates the private, encrypted bucket and a key that can use only that bucket.
set -eu
export MC_HOST_m="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@minio:9000"
mc mb --ignore-existing "m/$S3_BUCKET"
mc anonymous set none "m/$S3_BUCKET"
mc encrypt set sse-s3 "m/$S3_BUCKET"
cat > /tmp/policy.json <<P
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:ListBucket","s3:GetBucketLocation"],"Resource":["arn:aws:s3:::$S3_BUCKET"]},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::$S3_BUCKET/*"]}]}
P
mc admin policy create m medora-files /tmp/policy.json
mc admin user add m "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY"
mc admin policy attach m medora-files --user "$S3_ACCESS_KEY_ID" 2>/dev/null ||
  mc admin user info m "$S3_ACCESS_KEY_ID" | grep -q medora-files
