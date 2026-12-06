package com.worxbend.vesper

/** Where upload bytes go. Unset configuration means the server proxies them. */
enum UploadMode:
  case Proxy
  case Direct
