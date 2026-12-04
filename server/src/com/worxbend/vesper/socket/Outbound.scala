package com.worxbend.vesper.socket

import org.apache.pekko.stream.BoundedSourceQueue
import org.apache.pekko.stream.QueueOfferResult
import org.apache.pekko.stream.UniqueKillSwitch

/**
 * The server-to-client side of one socket: a bounded queue of rendered frames and
 * a switch that ends the stream at once.
 */
final class Outbound(queue: BoundedSourceQueue[String], switch: UniqueKillSwitch):
  def offer(frame: String): QueueOfferResult = queue.offer(frame)

  /** Closes the socket now and drops whatever is still queued. Used for a client too slow to read. */
  def hangUp(): Unit = switch.shutdown()

  /** Lets the queued frames (a closing frame, for example) drain, then closes the socket. */
  def finish(): Unit =
    if !queue.isCompleted then
      // complete throws when the stream already detached the queue.
      try queue.complete()
      catch case _: IllegalStateException => ()
