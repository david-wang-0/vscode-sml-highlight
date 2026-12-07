(* A fixture for the highlighter tests: every prefix of this file is classified. *)
signature QUEUE =
sig
  (*!
   * A queue.
   * Requires: nothing.
   * Ensures: FIFO order.
   *)
  type 'a queue
  exception Empty
  val empty : 'a queue
  val push : 'a * 'a queue -> 'a queue
  val pop : 'a queue -> ('a * 'a queue) option
end

structure Queue :> QUEUE where type 'a queue = 'a list * 'a list =
struct
  type 'a queue = 'a list * 'a list
  exception Empty
  datatype 'a step = Done | More of 'a * {rest : 'a list, n : int}
  infixr 5 +++
  fun xs +++ ys = xs @ ys
  val empty = ([], [])
  fun push (x, (f, b)) = (f, x :: b)
  fun pop ([], []) = NONE
    | pop ([], b) = pop (rev b, [])
    | pop (x :: f, b) = SOME (x, (f, b))
  fun size (q : 'a queue) : int =
    case q of (f, b) => length f + length b handle Overflow => ~1
  val s = "tab\t gap \
          \end" ^ String.str #"c" (* TODO: 0wx1F, 1.5e~3 *)
  local val r = ref 0 in fun tick () = (r := !r + 1; #1 (!r, 0)) end
end

functor Wrap (Q : QUEUE) : QUEUE = struct open Q end
